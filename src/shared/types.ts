/** What the server's JSON API answers; shared by server and browser. */

/** Where a customer account comes from. Accounts from the environment cannot be changed in the panel. */
export type AccountSource = "env" | "stored" | "demo";

/** A netcup customer account as the browser sees it: secrets never leave the server. */
export interface AccountView {
  readonly id: string;
  readonly name: string;
  readonly customerNumber: string;
  readonly source: AccountSource;
  /** Key of netcup's REST API, as its last four characters, e.g. "••••3f9a"; `null` = none. */
  readonly restApiKey: string | null;
  /** Key of the CCP API (legacy), the same way. */
  readonly apiKey: string | null;
  readonly apiPassword: boolean;
  /** A refresh token for the server control panel (SCP) is set. */
  readonly scp: boolean;
  /** Domains from the environment: fixed. */
  readonly fixedDomains: readonly string[];
  /** Domains added in the panel. */
  readonly domains: readonly string[];
}

/** What the browser sends to create or change an account kept by the panel. */
export interface AccountInput {
  readonly name: string;
  /** Needed with the CCP API (legacy) only. */
  readonly customerNumber: string;
  /** Empty or missing = keep the one stored. */
  readonly restApiKey?: string;
  readonly apiKey?: string;
  readonly apiPassword?: string;
  readonly domains: readonly string[];
}

export interface SessionView {
  /** An admin password is set (ADMIN_PASSWORD). */
  readonly loginRequired: boolean;
  readonly signedIn: boolean;
}

export interface ContainerView {
  readonly version: string;
  /** Where the panel keeps what is set in it; `null` = nothing is kept (ephemeral). */
  readonly dataDir: string | null;
  /** DATA_DIR is set but the panel cannot write there (it runs ephemeral). */
  readonly dataDirProblem: {
    readonly dir: string;
    readonly code: string;
    readonly user: string;
    readonly owner: string | null;
  } | null;
  readonly loginRequired: boolean;
  readonly demo: boolean;
  readonly accountsFromEnv: number;
  readonly accountsStored: number;
}

export interface DnsZone {
  readonly name: string;
  readonly ttl: string;
  readonly serial: string;
  readonly refresh: string;
  readonly retry: string;
  readonly expire: string;
  readonly dnssec: boolean;
  /** Which netcup API serves the zone: the CCP API (legacy), the REST API (CloudDNS) or demo data. */
  readonly api?: DnsApi;
  /** REST API: the revision holding the records shown. */
  readonly revision?: { readonly id: string; readonly state: string };
}

export type DnsApi = "ccp" | "rest" | "demo";

export interface DnsRecord {
  readonly id: string;
  readonly hostname: string;
  readonly type: string;
  readonly priority: string;
  readonly destination: string;
  readonly state: string;
  /** Seconds; REST API only ("" or missing = the zone's TTL). */
  readonly ttl?: string;
  /** REST API: netcup does not let this record be changed (e.g. its own NS records). */
  readonly immutable?: boolean;
}

export interface ZoneAnswer {
  readonly zone: DnsZone;
  readonly records: readonly DnsRecord[];
}

export interface ServerView {
  readonly id: string;
  /** netcup's name, e.g. "v2202…". */
  readonly name: string;
  readonly nickname: string;
  readonly hostname: string;
  readonly state: "running" | "stopped" | "unknown";
  /** The SCP's own state, e.g. RUNNING, SHUTOFF, PAUSED, CRASHED. */
  readonly stateRaw: string;
  readonly product: string;
  readonly location: string;
  readonly ipv4: readonly string[];
  readonly ipv6: readonly string[];
  readonly cores: number;
  readonly memoryGiB: number;
  readonly diskGiB: number;
  readonly uptimeSeconds: number | null;
  readonly rescue: boolean;
  readonly disabled: boolean;
  /** netcup slows the network down (traffic limit reached). */
  readonly throttled: boolean;
}

export interface ServersAnswer {
  /** The account is connected to the SCP (or a demo account). */
  readonly connected: boolean;
  readonly servers: readonly ServerView[];
}

export type ServerAction = "start" | "shutdown" | "poweroff" | "reset";

/** A running change at the SCP. */
export interface TaskView {
  readonly uuid: string;
  readonly state: string;
  readonly done: boolean;
  readonly failed: boolean;
  readonly message: string | null;
}

/** The device sign-in at netcup for the SCP, as the browser follows it. */
export type ScpConnectView =
  | {
      readonly state: "waiting";
      readonly userCode: string;
      readonly verificationUri: string;
      readonly verificationUriComplete: string | null;
      readonly expiresAt: string;
    }
  | { readonly state: "connected" | "expired" | "denied" | "none" };

/** What `POST /api/dns/<account>/<domain>/preview` answers. */
export interface DnsPreview {
  readonly changes: readonly import("./dns.ts").RecordChange[];
  /** Records that cannot go to netcup like this, by their place in the list sent. */
  readonly problems: readonly { readonly index: number; readonly key: string }[];
  /** Fingerprint of the records the preview was made against; the apply sends it back. */
  readonly basis: string;
}

/** An error the API answers with: a text key the browser translates, and details. */
export interface ApiError {
  readonly error: string;
  readonly detail?: string;
}

/**
 * Where a change stands on its way out (DNS status):
 *   queued       netcup has the record but marks it as not active yet
 *   saved        netcup has it; its name servers do not answer it like that yet
 *   nameservers  every name server of the zone answers it like that
 *   global       the public resolvers answer it like that too
 */
export type PublishStage = "queued" | "saved" | "nameservers" | "global";

export interface ServerAnswer {
  readonly name: string;
  readonly address: string;
  /** `null` = the server did not answer. */
  readonly match: boolean | null;
  /** What it answered, or the error. */
  readonly values: readonly string[];
  readonly error: string | null;
  /** Seconds a resolver may keep the answer (A and AAAA). */
  readonly ttl: number | null;
}

/** One record set (host and type) and how far it has got. */
export interface RecordSetStatus {
  readonly hostname: string;
  readonly type: string;
  /** What should be answered; empty for a set deleted with the last change. */
  readonly expected: readonly string[];
  /** Touched by the last change sent from this panel. */
  readonly changed: boolean;
  /** `false` for types this check cannot ask for (shown as "not checked"). */
  readonly checked: boolean;
  readonly stage: PublishStage;
  readonly nameservers: readonly ServerAnswer[];
  readonly resolvers: readonly ServerAnswer[];
}

export interface ZoneStatus {
  readonly checkedAt: string;
  /** Serial of the zone at netcup. */
  readonly serial: string;
  readonly nameservers: readonly {
    readonly name: string;
    readonly address: string;
    readonly serial: number | null;
  }[];
  readonly resolvers: readonly { readonly name: string; readonly address: string }[];
  /** When the last change was sent from this panel, and when caches must have it at the latest. */
  readonly changedAt: string | null;
  readonly latestEverywhere: string | null;
  readonly sets: readonly RecordSetStatus[];
}

/** What "Test connection" found. */
export interface KeyCheckView {
  readonly rest: { readonly domains: number; readonly cloudDns: number } | null;
  readonly ccp: boolean;
  readonly requests: number;
}

/** One finding of the mail check of a domain. */
export interface MailFinding {
  readonly check: "mx" | "spf" | "dkim" | "dmarc" | "dnssec";
  readonly tone: "good" | "info" | "warn" | "bad" | "muted";
  /** Text key of the finding. */
  readonly key: string;
  /** Records found (or, for DKIM without a key, the selectors tried). */
  readonly values: readonly string[];
  readonly count?: number;
}

export interface MailCheck {
  readonly checkedAt: string;
  /** The resolver asked. */
  readonly resolver: string;
  readonly findings: readonly MailFinding[];
}

/** The certificate a website showed. */
export interface SiteTls {
  readonly validTo: string;
  readonly issuer: string;
  /** Why the browser would not trust it (e.g. "CERT_HAS_EXPIRED"); `null` = trusted. */
  readonly problem: string | null;
}

/** The last check of one website, with its verdict. */
export interface SiteResult {
  readonly url: string;
  readonly checkedAt: string;
  readonly tone: "good" | "warn" | "bad";
  readonly key: string;
  readonly values: Readonly<Record<string, string | number>>;
  /** HTTP status, or `null` when there was no answer. */
  readonly status: number | null;
  readonly ms: number | null;
  readonly redirect: string | null;
  readonly error: string | null;
  readonly tls: SiteTls | null;
  /** Days until the certificate runs out, when it was checked. */
  readonly daysLeft: number | null;
  /** Since when the verdict's tone is as it is (as far as the panel saw). */
  readonly since: string;
}

export interface SitesAnswer {
  /** Set in the environment: fixed. */
  readonly fixed: readonly string[];
  /** Set in the panel. */
  readonly sites: readonly string[];
  readonly results: readonly SiteResult[];
  /** Minutes between background checks; `null` = off. */
  readonly everyMinutes: number | null;
}

export type PleskKind = "web" | "mail";

/** A Plesk of the account's web hosting, as the browser sees it: never the password. */
export interface PleskView {
  readonly kind: PleskKind;
  /** Address of the Plesk, e.g. "https://host.example.net:8443/"; `null` = not set. */
  readonly url: string | null;
  readonly user: string | null;
  /** Hosting packages: Plesk accounts the same login can switch to. */
  readonly packages: readonly { readonly name: string; readonly id: string }[];
  /** A password is kept, so the panel can sign in. */
  readonly password: boolean;
  /** Set in the environment: not changeable in the panel. */
  readonly fixed: boolean;
}

export interface HostingView {
  readonly plesks: readonly PleskView[];
}

/** What the browser sends to set a Plesk; an empty password keeps the one kept. */
export interface PleskInput {
  readonly url: string;
  readonly user: string;
  readonly packages?: readonly { readonly name: string; readonly id: string }[];
  readonly password?: string;
  /** Forget the password. */
  readonly forgetPassword?: boolean;
}
