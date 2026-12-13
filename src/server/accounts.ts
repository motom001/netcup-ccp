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
import type {
  AccountInput,
  AccountSource,
  AccountView,
  PleskInput,
  PleskKind,
} from "../shared/types.ts";
import { splitList, type EnvAccount, type EnvPlesk } from "./config.ts";
import { MAX_PLESKS, PLESK_KINDS, pleskUrl, switchIdOf, type Plesk } from "./hosting.ts";
import { MAX_SITES, siteUrl } from "./sites/url.ts";
import { CcpClient, type Fetch } from "./netcup/ccp.ts";
import { RateGuard } from "./netcup/limit.ts";
import { RestClient, isRestKey } from "./netcup/rest.ts";
import { DEMO_ACCOUNTS, type DemoAccount } from "./netcup/demo.ts";
import { DemoDns, type DnsProvider } from "./netcup/dns.ts";
import { DemoScp } from "./netcup/demo-scp.ts";
import { ScpClient, ScpDeviceFlow, type DeviceStart } from "./netcup/scp.ts";
import type { ScpConnectView, ServerAction, ServerView, TaskView } from "../shared/types.ts";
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
  /**
   * SCP refresh tokens by account id, from the sign-in in the panel or renewed by netcup; "" =
   * disconnected in the panel (also over a token from the environment).
   */
  readonly scpTokens?: Readonly<Record<string, string>>;
  /** Websites watched, set in the panel, by account id. */
  readonly sites?: Readonly<Record<string, readonly string[]>>;
  /** Plesk sign-ins set in the panel, by account id. */
  readonly plesks?: Readonly<Record<string, readonly StoredPlesk[]>>;
  /** Before several per account: one per kind (read once, then written as `plesks`). */
  readonly plesk?: Readonly<
    Record<string, Partial<Record<PleskKind, Omit<StoredPlesk, "id" | "name" | "kind">>>>
  >;
}

type StoredPlesk = Omit<Plesk, "fixed">;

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
  /** Websites from the environment (or the demo): fixed. */
  readonly fixedSites: readonly string[];
  /** Websites added in the panel. */
  readonly sites: readonly string[];
  /** The web hosting's Plesk sign-ins, web and mail. */
  readonly plesks: readonly Plesk[];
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
  private demoScp = new Map<string, DemoScp>();
  private scpClients = new Map<string, { token: string; client: ScpClient }>();
  private devices = new Map<string, DeviceStart & { until: number; nextPoll: number }>();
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

  /** The account's SCP token: the newest kept by the panel, else the one from the environment. */
  private scpToken(id: string, fromEnv: string | null): string | null {
    const kept = this.saved.scpTokens?.[id];
    if (kept !== undefined) return kept === "" ? null : kept;
    return fromEnv;
  }

  private async keepScpToken(id: string, token: string): Promise<void> {
    if (this.saved.scpTokens?.[id] === token) return;
    await this.save({ ...this.saved, scpTokens: { ...this.saved.scpTokens, [id]: token } });
  }

  /** The account's servers at the SCP: a client, the demo servers, or `null` when not connected. */
  private scpOf(account: Account): ScpClient | DemoScp | null {
    if (account.demo) {
      let demo = this.demoScp.get(account.id);
      if (!demo) {
        demo = new DemoScp(account.demo.servers, this.clock);
        this.demoScp.set(account.id, demo);
      }
      return demo;
    }
    const token = account.scpRefreshToken;
    if (!token) return null;
    const known = this.scpClients.get(account.id);
    if (known?.token === token) return known.client;
    const client = new ScpClient(token, {
      ...(this.fetch ? { fetch: this.fetch } : {}),
      clock: this.clock,
      onToken: (next) => {
        // The client already uses the new token; keep it for the next start.
        this.scpClients.set(account.id, { token: next, client });
        void this.keepScpToken(account.id, next).catch((error: unknown) =>
          console.error(`SCP token of ${account.id} not kept: ${(error as Error).message}`),
        );
      },
    });
    this.scpClients.set(account.id, { token, client });
    return client;
  }

  async servers(account: Account): Promise<{ connected: boolean; servers: ServerView[] }> {
    const scp = this.scpOf(account);
    if (!scp) return { connected: false, servers: [] };
    return {
      connected: true,
      servers: scp instanceof DemoScp ? await scp.list() : await scp.servers(),
    };
  }

  async serverAction(
    account: Account,
    serverId: string,
    action: ServerAction,
  ): Promise<TaskView | null> {
    const scp = this.scpOf(account);
    if (!scp) throw new InputError("scp.error.notConnected");
    return scp.act(serverId, action);
  }

  async serverTask(account: Account, uuid: string): Promise<TaskView> {
    const scp = this.scpOf(account);
    if (!scp) throw new InputError("scp.error.notConnected");
    return scp.task(uuid);
  }

  /** Starts the sign-in at netcup: a code for the person to confirm there. */
  async scpConnect(account: Account): Promise<ScpConnectView> {
    if (account.demo) throw new InputError("error.readOnly");
    const start = await new ScpDeviceFlow(this.fetch ? { fetch: this.fetch } : {}).start();
    const now = this.clock();
    this.devices.set(account.id, {
      ...start,
      until: now + start.expiresIn * 1000,
      nextPoll: now + start.interval * 1000,
    });
    return this.waiting(account.id) ?? { state: "expired" };
  }

  private waiting(id: string): ScpConnectView | null {
    const d = this.devices.get(id);
    if (!d) return null;
    return {
      state: "waiting",
      userCode: d.userCode,
      verificationUri: d.verificationUri,
      verificationUriComplete: d.verificationUriComplete,
      expiresAt: new Date(d.until).toISOString(),
    };
  }

  /** Has the person confirmed the code? Asks netcup at most as often as it allows. */
  async scpConnectState(account: Account): Promise<ScpConnectView> {
    const d = this.devices.get(account.id);
    if (!d) return { state: account.scpRefreshToken ? "connected" : "none" };
    const now = this.clock();
    if (now > d.until) {
      this.devices.delete(account.id);
      return { state: "expired" };
    }
    if (now < d.nextPoll) return this.waiting(account.id)!;
    const answer = await new ScpDeviceFlow(this.fetch ? { fetch: this.fetch } : {}).poll(
      d.deviceCode,
    );
    if (answer.state === "connected") {
      this.devices.delete(account.id);
      this.scpClients.delete(account.id);
      await this.keepScpToken(account.id, answer.refreshToken);
      return { state: "connected" };
    }
    if (answer.state === "expired" || answer.state === "denied") {
      this.devices.delete(account.id);
      return { state: answer.state };
    }
    const interval = answer.state === "slow-down" ? d.interval + 5 : d.interval;
    this.devices.set(account.id, { ...d, interval, nextPoll: now + interval * 1000 });
    return this.waiting(account.id)!;
  }

  /** Forgets the SCP sign-in and ends it at netcup. */
  async scpDisconnect(account: Account): Promise<void> {
    if (account.demo) throw new InputError("error.readOnly");
    this.devices.delete(account.id);
    this.scpClients.delete(account.id);
    const token = account.scpRefreshToken;
    await this.save({ ...this.saved, scpTokens: { ...this.saved.scpTokens, [account.id]: "" } });
    if (token) await new ScpDeviceFlow(this.fetch ? { fetch: this.fetch } : {}).revoke(token);
  }

  /** Uses every SCP sign-in once, so none runs out after 30 days without use. */
  async keepScpAlive(): Promise<void> {
    for (const account of this.list()) {
      if (account.demo || !account.scpRefreshToken) continue;
      const scp = this.scpOf(account);
      if (!(scp instanceof ScpClient)) continue;
      await scp
        .accessToken(true)
        .catch((error: unknown) =>
          console.error(`SCP sign-in of ${account.id}: ${(error as Error).message}`),
        );
    }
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
        scpRefreshToken: this.scpToken(e.id, e.scpRefreshToken),
        fixedDomains: e.domains,
        domains: extra.filter((d) => !e.domains.includes(d)),
        fixedSites: e.sites,
        sites: this.sitesSet(e.id, e.sites),
        plesks: this.plesksOf(e.id, e.plesks),
        demo: null,
      };
    });
    const stored = this.saved.accounts.map((s): Account => ({
      ...s,
      restApiKey: s.restApiKey ?? null,
      source: "stored",
      scpRefreshToken: this.scpToken(s.id, null),
      fixedDomains: [],
      fixedSites: [],
      sites: this.sitesSet(s.id, []),
      plesks: this.plesksOf(s.id, []),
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
          fixedSites: d.sites,
          sites: this.sitesSet(d.id, d.sites),
          plesks: this.plesksOf(d.id, d.plesks),
          demo: d,
        }))
      : [];
    return [...fromEnv, ...stored, ...demo];
  }

  private sitesSet(id: string, fixed: readonly string[]): string[] {
    return (this.saved.sites?.[id] ?? []).filter((s) => !fixed.includes(s));
  }

  /** Sets the websites added in the panel (any account, also from the environment). */
  async setSites(id: string, list: readonly string[]): Promise<Account> {
    const account = this.get(id);
    if (!account) throw new InputError("error.notFound");
    const sites: string[] = [];
    for (const entry of list) {
      if (typeof entry !== "string") throw new InputError("error.site");
      const url = siteUrl(entry);
      if (!url) throw new InputError("error.site");
      if (!sites.includes(url) && !account.fixedSites.includes(url)) sites.push(url);
    }
    if (sites.length + account.fixedSites.length > MAX_SITES) throw new InputError("error.sites");
    await this.save({ ...this.saved, sites: { ...this.saved.sites, [id]: sites } });
    return this.get(id)!;
  }

  /** The Plesk sign-ins kept in the panel, also those written before several were possible. */
  private storedPlesks(id: string): readonly StoredPlesk[] {
    const kept = this.saved.plesks?.[id];
    if (kept) return kept;
    const old = this.saved.plesk?.[id] ?? {};
    return PLESK_KINDS.flatMap((kind) => {
      const one = old[kind];
      if (!one) return [];
      const name = kind === "web" ? "Web-Plesk" : "Mail-Plesk";
      return [
        {
          id: kind,
          name,
          kind,
          url: one.url,
          user: one.user,
          password: one.password,
          switchId: null,
        },
      ];
    });
  }

  private plesksOf(id: string, fixed: readonly EnvPlesk[]): Plesk[] {
    return [
      ...fixed.map((p) => ({ ...p, fixed: true })),
      ...this.storedPlesks(id).map((p) => ({ ...p, fixed: false })),
    ];
  }

  private pleskFrom(input: PleskInput, before: StoredPlesk | null, id: string): StoredPlesk {
    const kind = input.kind;
    if (!PLESK_KINDS.includes(kind)) throw new InputError("error.request");
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (name === "" || name.length > 60) throw new InputError("error.name");
    const url = pleskUrl(typeof input.url === "string" ? input.url : "");
    if (!url) throw new InputError("error.pleskUrl");
    const user = typeof input.user === "string" ? input.user.trim() : "";
    const password = typeof input.password === "string" ? input.password : "";
    if (user.length > 200 || password.length > 200) throw new InputError("error.secret");
    const switchId = switchIdOf(input.switchId);
    if (switchId === undefined) throw new InputError("error.pleskSwitchId");
    return {
      id,
      name,
      kind,
      url,
      user: user || null,
      password: input.forgetPassword ? null : password || before?.password || null,
      switchId,
    };
  }

  private async savePlesks(id: string, plesks: readonly StoredPlesk[]): Promise<Account> {
    await this.save({ ...this.saved, plesks: { ...this.saved.plesks, [id]: plesks } });
    return this.get(id)!;
  }

  async addPlesk(id: string, input: PleskInput): Promise<Account> {
    const account = this.get(id);
    if (!account) throw new InputError("error.notFound");
    if (account.plesks.length >= MAX_PLESKS) throw new InputError("error.plesks");
    const plesk = this.pleskFrom(input, null, `p-${randomBytes(4).toString("hex")}`);
    return this.savePlesks(id, [...this.storedPlesks(id), plesk]);
  }

  async updatePlesk(id: string, pleskId: string, input: PleskInput): Promise<Account> {
    const account = this.get(id);
    if (!account) throw new InputError("error.notFound");
    const kept = this.storedPlesks(id);
    const before = kept.find((p) => p.id === pleskId);
    if (!before) {
      throw new InputError(
        account.plesks.some((p) => p.id === pleskId) ? "error.readOnly" : "error.notFound",
      );
    }
    const plesk = this.pleskFrom(input, before, pleskId);
    return this.savePlesks(
      id,
      kept.map((p) => (p.id === pleskId ? plesk : p)),
    );
  }

  async removePlesk(id: string, pleskId: string): Promise<Account> {
    const account = this.get(id);
    if (!account) throw new InputError("error.notFound");
    const kept = this.storedPlesks(id);
    if (!kept.some((p) => p.id === pleskId)) {
      throw new InputError(
        account.plesks.some((p) => p.id === pleskId) ? "error.readOnly" : "error.notFound",
      );
    }
    return this.savePlesks(
      id,
      kept.filter((p) => p.id !== pleskId),
    );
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
