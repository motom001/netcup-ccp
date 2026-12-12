/**
 * The netcup customer accounts of the panel, from three sources:
 *
 *   env     set when the container starts (fixed; the panel adds domains at most)
 *   stored  set up in the panel, kept in DATA_DIR/accounts.json (only in memory without DATA_DIR)
 *   demo    made-up accounts with NETCUP_DEMO=true
 *
 * Secrets stay on the server; the browser sees `AccountView`, with at most the key's last four
 * characters.
 */
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AccountInput, AccountSource, AccountView } from "../shared/types.ts";
import { splitList, type EnvAccount } from "./config.ts";
import { CcpClient, type Fetch } from "./netcup/ccp.ts";
import { DEMO_ACCOUNTS, type DemoAccount } from "./netcup/demo.ts";
import { DemoDns, type DnsProvider } from "./netcup/dns.ts";

export interface StoredAccount {
  readonly id: string;
  readonly name: string;
  readonly customerNumber: string;
  readonly apiKey: string | null;
  readonly apiPassword: string | null;
  readonly domains: readonly string[];
}

interface Saved {
  readonly version: 1;
  readonly accounts: readonly StoredAccount[];
  /** Domains added in the panel to accounts from the environment, by account id. */
  readonly extraDomains: Readonly<Record<string, readonly string[]>>;
}

export interface Account {
  readonly id: string;
  readonly name: string;
  readonly customerNumber: string;
  readonly source: AccountSource;
  readonly apiKey: string | null;
  readonly apiPassword: string | null;
  readonly scpRefreshToken: string | null;
  readonly fixedDomains: readonly string[];
  readonly domains: readonly string[];
  readonly demo: DemoAccount | null;
}

/** A domain name as the CCP API takes it: lower case, labels of letters, digits and "-". */
export const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;

export class InputError extends Error {
  readonly key: string;
  constructor(key: string) {
    super(key);
    this.key = key;
  }
}

const mask = (key: string | null) => (key ? `••••${key.slice(-4)}` : null);

export function viewOf(account: Account): AccountView {
  return {
    id: account.id,
    name: account.name,
    customerNumber: account.customerNumber,
    source: account.source,
    apiKey: mask(account.apiKey),
    apiPassword: account.apiPassword !== null,
    scp: account.scpRefreshToken !== null,
    fixedDomains: account.fixedDomains,
    domains: account.domains,
  };
}

function cleanDomains(list: readonly string[]): string[] {
  const domains = [...new Set(splitList(list.join(",")).map((d) => d.replace(/\.$/u, "")))];
  for (const d of domains) if (!DOMAIN.test(d)) throw new InputError("error.domain");
  if (domains.length > 500) throw new InputError("error.domain");
  return domains.sort();
}

export class Accounts {
  private saved: Saved = { version: 1, accounts: [], extraDomains: {} };
  private clients = new Map<string, { key: string; client: CcpClient }>();
  private demoDns = new Map<string, DemoDns>();
  private writing: Promise<void> = Promise.resolve();

  private readonly env: readonly EnvAccount[];
  private readonly demo: boolean;
  private readonly file: string | null;
  private readonly fetch: Fetch | undefined;
  private clock: () => number = Date.now;

  private constructor(
    env: readonly EnvAccount[],
    demo: boolean,
    file: string | null,
    fetch: Fetch | undefined,
  ) {
    this.env = env;
    this.demo = demo;
    this.file = file;
    this.fetch = fetch;
  }

  static async open(options: {
    readonly env: readonly EnvAccount[];
    readonly demo: boolean;
    readonly dataDir: string | null;
    readonly fetch?: Fetch;
    /** Time for the demo zones' history (tests move it on). */
    readonly clock?: () => number;
  }): Promise<Accounts> {
    const file = options.dataDir ? join(options.dataDir, "accounts.json") : null;
    const accounts = new Accounts(options.env, options.demo, file, options.fetch);
    if (options.clock) accounts.clock = options.clock;
    if (file) {
      await mkdir(options.dataDir!, { recursive: true, mode: 0o700 });
      try {
        const data = JSON.parse(await readFile(file, "utf8")) as Saved;
        if (data.version === 1) accounts.saved = data;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    return accounts;
  }

  get persistent(): boolean {
    return this.file !== null;
  }

  list(): Account[] {
    const fromEnv = this.env.map((e): Account => {
      const extra = this.saved.extraDomains[e.id] ?? [];
      return {
        id: e.id,
        name: e.name,
        customerNumber: e.customerNumber,
        source: "env",
        apiKey: e.apiKey,
        apiPassword: e.apiPassword,
        scpRefreshToken: e.scpRefreshToken,
        fixedDomains: e.domains,
        domains: extra.filter((d) => !e.domains.includes(d)),
        demo: null,
      };
    });
    const stored = this.saved.accounts.map((s): Account => ({
      ...s,
      source: "stored",
      scpRefreshToken: null,
      fixedDomains: [],
      demo: null,
    }));
    const demo = this.demo
      ? DEMO_ACCOUNTS.map((d): Account => ({
          id: d.id,
          name: d.name,
          customerNumber: d.customerNumber,
          source: "demo",
          apiKey: "demo-key-0000",
          apiPassword: "demo",
          scpRefreshToken: "demo",
          fixedDomains: Object.keys(d.zones),
          domains: [],
          demo: d,
        }))
      : [];
    return [...fromEnv, ...stored, ...demo];
  }

  get(id: string): Account | undefined {
    return this.list().find((a) => a.id === id);
  }

  /** Where the account's DNS comes from; `null` without keys. */
  dns(account: Account): DnsProvider | null {
    if (account.demo) {
      let demo = this.demoDns.get(account.id);
      if (!demo) {
        demo = new DemoDns(account.demo.zones, this.clock);
        this.demoDns.set(account.id, demo);
      }
      return demo;
    }
    return this.ccp(account);
  }

  /** The CCP client of an account with keys; one per account, so the session is reused. */
  ccp(account: Account): CcpClient | null {
    if (!account.apiKey || !account.apiPassword || account.demo) return null;
    const key = `${account.customerNumber}\n${account.apiKey}\n${account.apiPassword}`;
    const known = this.clients.get(account.id);
    if (known?.key === key) return known.client;
    const client = new CcpClient(
      {
        customerNumber: account.customerNumber,
        apiKey: account.apiKey,
        apiPassword: account.apiPassword,
      },
      this.fetch ? { fetch: this.fetch } : {},
    );
    this.clients.set(account.id, { key, client });
    return client;
  }

  private check(input: AccountInput) {
    const name = input.name?.trim() ?? "";
    const customerNumber = input.customerNumber?.trim() ?? "";
    if (name === "" || name.length > 80) throw new InputError("error.name");
    if (!/^\d{1,12}$/u.test(customerNumber)) throw new InputError("error.customerNumber");
    for (const s of [input.apiKey, input.apiPassword]) {
      if (s !== undefined && s.length > 200) throw new InputError("error.secret");
    }
    return { name, customerNumber, domains: cleanDomains(input.domains ?? []) };
  }

  async create(input: AccountInput): Promise<Account> {
    const { name, customerNumber, domains } = this.check(input);
    const apiKey = input.apiKey?.trim() || null;
    const apiPassword = input.apiPassword?.trim() || null;
    if (!apiKey || !apiPassword) throw new InputError("error.keys");
    const id = `a-${randomBytes(5).toString("hex")}`;
    const account: StoredAccount = { id, name, customerNumber, apiKey, apiPassword, domains };
    await this.save({ ...this.saved, accounts: [...this.saved.accounts, account] });
    return this.get(id)!;
  }

  async update(id: string, input: AccountInput): Promise<Account> {
    const account = this.get(id);
    if (!account) throw new InputError("error.notFound");
    if (account.source === "demo") throw new InputError("error.readOnly");
    if (account.source === "env") {
      // From the environment only the domains can be added to.
      const domains = cleanDomains(input.domains ?? []).filter(
        (d) => !account.fixedDomains.includes(d),
      );
      await this.save({
        ...this.saved,
        extraDomains: { ...this.saved.extraDomains, [id]: domains },
      });
      return this.get(id)!;
    }
    const { name, customerNumber, domains } = this.check(input);
    const accounts = this.saved.accounts.map((s) =>
      s.id === id
        ? {
            ...s,
            name,
            customerNumber,
            domains,
            apiKey: input.apiKey?.trim() || s.apiKey,
            apiPassword: input.apiPassword?.trim() || s.apiPassword,
          }
        : s,
    );
    await this.save({ ...this.saved, accounts });
    return this.get(id)!;
  }

  async remove(id: string): Promise<void> {
    const account = this.get(id);
    if (!account) throw new InputError("error.notFound");
    if (account.source !== "stored") throw new InputError("error.readOnly");
    this.clients.delete(id);
    await this.save({ ...this.saved, accounts: this.saved.accounts.filter((s) => s.id !== id) });
  }

  /** Writes one change after the other; a new file replaces the old one in one step. */
  private async save(next: Saved): Promise<void> {
    this.saved = next;
    if (!this.file) return;
    const file = this.file;
    const write = async () => {
      const temp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
      await writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
      await chmod(temp, 0o600);
      await rename(temp, file);
    };
    this.writing = this.writing.then(write, write);
    await this.writing;
  }
}
