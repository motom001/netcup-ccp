/**
 * The netcup customer accounts of the panel, from three sources:
 *
 *   env     set when the container starts (fixed; the panel adds domains at most)
 *   stored  set up in the panel, kept in DATA_DIR/accounts.json (only in memory without DATA_DIR)
 *   demo    made-up accounts with NETCUP_DEMO=true
 *
 * Secrets stay on the server; the browser sees `AccountView`, with at most the key's last four
 * characters.
 *
 * An account has a key of netcup's REST API (one key, for domains on CloudDNS), keys of the older
 * CCP API (customer number, key and password, for domains on the older name servers), or both. Per
 * domain the panel takes the REST API when netcup says the domain is on CloudDNS, else the CCP API.
 */
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AccountInput, AccountSource, AccountView } from "../shared/types.ts";
import { splitList, type EnvAccount } from "./config.ts";
import { CcpClient, type Fetch } from "./netcup/ccp.ts";
import { RateGuard } from "./netcup/limit.ts";
import { RestClient, isRestKey } from "./netcup/rest.ts";
import { DEMO_ACCOUNTS, type DemoAccount } from "./netcup/demo.ts";
import { DemoDns, type DnsProvider } from "./netcup/dns.ts";
import type { RecordChange } from "../shared/dns.ts";
import type { DnsRecord, DnsZone } from "../shared/types.ts";

export interface StoredAccount {
  readonly id: string;
  readonly name: string;
  readonly customerNumber: string;
  /** Key of the REST API (missing in files written before it). */
  readonly restApiKey?: string | null;
  /** Keys of the CCP API (legacy). */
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
  readonly restApiKey: string | null;
  /** CCP API (legacy) key and password. */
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
    restApiKey: mask(account.restApiKey),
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
  private clientSets = new Map<string, { key: string; clients: Clients }>();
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
        restApiKey: e.restApiKey,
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
      restApiKey: s.restApiKey ?? null,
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
          restApiKey: null,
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
    const { rest, ccp } = this.clients(account);
    return rest || ccp ? new AccountDns(rest, ccp) : null;
  }

  /**
   * The clients of an account with keys; one set per account, so the CCP session is reused, and
   * one count of requests for both (netcup's limit is per customer account).
   */
  clients(account: Account): Clients {
    if (account.demo) return { rest: null, ccp: null, guard: null };
    const key = [
      account.restApiKey,
      account.customerNumber,
      account.apiKey,
      account.apiPassword,
    ].join("\n");
    const known = this.clientSets.get(account.id);
    if (known?.key === key) return known.clients;
    const guard = known?.clients.guard ?? new RateGuard(this.clock);
    const options = { guard, ...(this.fetch ? { fetch: this.fetch } : {}) };
    const clients: Clients = {
      guard,
      rest: account.restApiKey ? new RestClient(account.restApiKey, options) : null,
      ccp:
        account.apiKey && account.apiPassword && account.customerNumber
          ? new CcpClient(
              {
                customerNumber: account.customerNumber,
                apiKey: account.apiKey,
                apiPassword: account.apiPassword,
              },
              options,
            )
          : null,
    };
    this.clientSets.set(account.id, { key, clients });
    return clients;
  }

  /** The account's domains: set in the environment or the panel, and those the REST API lists. */
  async domainsOf(account: Account): Promise<string[]> {
    const own = [...account.fixedDomains, ...account.domains];
    const { rest } = this.clients(account);
    const listed = rest ? (await rest.domains()).map((d) => d.fqdn) : [];
    return [...new Set([...own, ...listed])].sort();
  }

  /** Tries the keys: what each API says. */
  async checkKeys(account: Account): Promise<KeyCheck> {
    const { rest, ccp, guard } = this.clients(account);
    if (!rest && !ccp) throw new InputError("error.keys");
    let restAnswer: KeyCheck["rest"] = null;
    if (rest) {
      await rest.check();
      const domains = await rest.domains();
      restAnswer = {
        domains: domains.length,
        cloudDns: domains.filter((d) => d.isDnsManaged).length,
      };
    }
    if (ccp) await ccp.check();
    return { rest: restAnswer, ccp: ccp !== null, requests: guard?.count() ?? 0 };
  }

  private check(input: AccountInput) {
    const name = input.name?.trim() ?? "";
    const customerNumber = input.customerNumber?.trim() ?? "";
    if (name === "" || name.length > 80) throw new InputError("error.name");
    if (customerNumber !== "" && !/^\d{1,12}$/u.test(customerNumber)) {
      throw new InputError("error.customerNumber");
    }
    for (const s of [input.restApiKey, input.apiKey, input.apiPassword]) {
      if (s !== undefined && s.length > 200) throw new InputError("error.secret");
    }
    return { name, customerNumber, domains: cleanDomains(input.domains ?? []) };
  }

  /** The keys after a change: empty fields keep what is stored; a REST key in the legacy field moves. */
  private keysOf(input: AccountInput, before: StoredAccount | null, customerNumber: string) {
    let restApiKey = input.restApiKey?.trim() || before?.restApiKey || null;
    let apiKey = input.apiKey?.trim() || before?.apiKey || null;
    const apiPassword = input.apiPassword?.trim() || before?.apiPassword || null;
    if (input.apiKey?.trim() && isRestKey(input.apiKey) && !input.apiPassword?.trim()) {
      restApiKey = input.apiKey.trim();
      apiKey = before?.apiKey ?? null;
    }
    const legacy = apiKey !== null || apiPassword !== null;
    if (legacy && (!apiKey || !apiPassword)) throw new InputError("error.legacyKeys");
    if (legacy && customerNumber === "") throw new InputError("error.customerNumber");
    if (!restApiKey && !legacy) throw new InputError("error.keys");
    return { restApiKey, apiKey, apiPassword };
  }

  async create(input: AccountInput): Promise<Account> {
    const { name, customerNumber, domains } = this.check(input);
    const keys = this.keysOf(input, null, customerNumber);
    const id = `a-${randomBytes(5).toString("hex")}`;
    const account: StoredAccount = { id, name, customerNumber, ...keys, domains };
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
    const before = this.saved.accounts.find((s) => s.id === id) ?? null;
    const keys = this.keysOf(input, before, customerNumber);
    const accounts = this.saved.accounts.map((s) =>
      s.id === id ? { ...s, name, customerNumber, domains, ...keys } : s,
    );
    await this.save({ ...this.saved, accounts });
    return this.get(id)!;
  }

  async remove(id: string): Promise<void> {
    const account = this.get(id);
    if (!account) throw new InputError("error.notFound");
    if (account.source !== "stored") throw new InputError("error.readOnly");
    this.clientSets.delete(id);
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

export interface Clients {
  readonly rest: RestClient | null;
  readonly ccp: CcpClient | null;
  readonly guard: RateGuard | null;
}

export interface KeyCheck {
  /** REST API: how many domains, and how many of them on CloudDNS. */
  readonly rest: { readonly domains: number; readonly cloudDns: number } | null;
  /** The CCP API keys work. */
  readonly ccp: boolean;
  /** Requests the panel sent for this account in the last minute. */
  readonly requests: number;
}

/** Per domain the REST API when the domain is on CloudDNS, else the CCP API. */
export class AccountDns implements DnsProvider {
  private readonly rest: RestClient | null;
  private readonly ccp: CcpClient | null;

  constructor(rest: RestClient | null, ccp: CcpClient | null) {
    this.rest = rest;
    this.ccp = ccp;
  }

  private async of(domain: string): Promise<DnsProvider> {
    if (this.rest) {
      const known = await this.rest.domain(domain);
      if (known?.isDnsManaged) return this.rest;
      if (!this.ccp) {
        throw new InputError(known ? "dns.error.needsLegacy" : "dns.error.notInAccount");
      }
    }
    if (this.ccp) return this.ccp;
    throw new InputError("error.keys");
  }

  async zone(domain: string): Promise<DnsZone> {
    return (await this.of(domain)).zone(domain);
  }

  async records(domain: string): Promise<DnsRecord[]> {
    return (await this.of(domain)).records(domain);
  }

  async update(domain: string, changes: readonly RecordChange[]): Promise<DnsRecord[]> {
    return (await this.of(domain)).update(domain, changes);
  }
}
