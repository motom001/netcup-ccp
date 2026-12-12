/** What the server's JSON API answers; shared by server and browser. */

/** Where a customer account comes from. Accounts from the environment cannot be changed in the panel. */
export type AccountSource = "env" | "stored" | "demo";

/** A netcup customer account as the browser sees it: secrets never leave the server. */
export interface AccountView {
  readonly id: string;
  readonly name: string;
  readonly customerNumber: string;
  readonly source: AccountSource;
  /** The API key's last four characters, e.g. "••••3f9a"; `null` = none. */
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
  readonly customerNumber: string;
  /** Empty or missing = keep the one stored. */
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
}

export interface DnsRecord {
  readonly id: string;
  readonly hostname: string;
  readonly type: string;
  readonly priority: string;
  readonly destination: string;
  readonly state: string;
}

export interface ZoneAnswer {
  readonly zone: DnsZone;
  readonly records: readonly DnsRecord[];
}

export interface ServerView {
  readonly id: string;
  readonly name: string;
  readonly nickname: string;
  readonly state: "running" | "stopped" | "unknown";
  readonly product: string;
  readonly location: string;
  readonly ipv4: readonly string[];
  readonly ipv6: readonly string[];
  readonly cores: number;
  readonly memoryGiB: number;
  readonly diskGiB: number;
}

export interface ServersAnswer {
  /** `false` = the SCP connection is not built yet for this account (only demo accounts have it). */
  readonly available: boolean;
  readonly servers: readonly ServerView[];
}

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
