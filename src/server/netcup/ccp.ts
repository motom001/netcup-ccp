/**
 * Client of netcup's CCP API (JSON), https://ccp.netcup.net/run/webservice/servers/endpoint.php?JSON
 *
 * Sign-in with customer number, API key and API password gives a session id that netcup ends after
 * 15 minutes without use. The client keeps it, renews it a little earlier, and signs in again once
 * when netcup says the session is no longer valid. DNS is open to every customer; domain functions
 * only to resellers, so they are not here.
 */
import type { RecordChange } from "../../shared/dns.ts";
import type { DnsRecord, DnsZone } from "../../shared/types.ts";

export const CCP_ENDPOINT = "https://ccp.netcup.net/run/webservice/servers/endpoint.php?JSON";

/** netcup ends a session after 15 minutes; renew it before. */
const SESSION_MS = 12 * 60 * 1000;
const TIMEOUT_MS = 20_000;

export interface CcpCredentials {
  readonly customerNumber: string;
  readonly apiKey: string;
  readonly apiPassword: string;
}

interface CcpAnswer {
  readonly status: string;
  readonly statuscode: number;
  readonly shortmessage?: string;
  readonly longmessage?: string;
  readonly responsedata?: unknown;
}

/** netcup answered with an error (or not at all). `code` is netcup's status code, 0 for none. */
export class CcpError extends Error {
  readonly code: number;
  constructor(message: string, code: number) {
    super(message);
    this.name = "CcpError";
    this.code = code;
  }
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const text = (v: unknown) => (v === undefined || v === null ? "" : String(v));

export class CcpClient {
  private session: { id: string; until: number } | null = null;
  private signingIn: Promise<string> | null = null;

  private readonly credentials: CcpCredentials;
  private readonly options: {
    readonly fetch?: Fetch;
    readonly endpoint?: string;
    readonly clock?: () => number;
  };

  constructor(
    credentials: CcpCredentials,
    options: {
      readonly fetch?: Fetch;
      readonly endpoint?: string;
      readonly clock?: () => number;
    } = {},
  ) {
    this.credentials = credentials;
    this.options = options;
  }

  private get clock() {
    return this.options.clock ?? Date.now;
  }

  private async call(action: string, param: Record<string, unknown>): Promise<unknown> {
    const fetch = this.options.fetch ?? globalThis.fetch;
    let response: Response;
    try {
      response = await fetch(this.options.endpoint ?? CCP_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ action, param }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new CcpError(`netcup is not reachable: ${(error as Error).message}`, 0);
    }
    if (!response.ok) throw new CcpError(`netcup answered HTTP ${response.status}`, 0);
    const answer = (await response.json()) as CcpAnswer;
    if (answer.status !== "success") {
      const message = [answer.shortmessage, answer.longmessage].filter(Boolean).join(" – ");
      throw new CcpError(message || "netcup refused the request", answer.statuscode ?? 0);
    }
    return answer.responsedata;
  }

  private async sessionId(): Promise<string> {
    if (this.session && this.session.until > this.clock()) return this.session.id;
    this.signingIn ??= (async () => {
      try {
        const data = (await this.call("login", {
          customernumber: this.credentials.customerNumber,
          apikey: this.credentials.apiKey,
          apipassword: this.credentials.apiPassword,
        })) as { apisessionid?: string } | undefined;
        if (!data?.apisessionid) throw new CcpError("netcup sent no session", 0);
        this.session = { id: data.apisessionid, until: this.clock() + SESSION_MS };
        return data.apisessionid;
      } finally {
        this.signingIn = null;
      }
    })();
    return this.signingIn;
  }

  /** A call with session; signs in again once when netcup no longer knows the session. */
  private async withSession(action: string, param: Record<string, unknown>): Promise<unknown> {
    const run = async () =>
      this.call(action, {
        ...param,
        customernumber: this.credentials.customerNumber,
        apikey: this.credentials.apiKey,
        apisessionid: await this.sessionId(),
      });
    try {
      return await run();
    } catch (error) {
      if (error instanceof CcpError && /session/iu.test(error.message)) {
        this.session = null;
        return run();
      }
      throw error;
    }
  }

  /** Signs in; throws `CcpError` when the keys do not fit. */
  async check(): Promise<void> {
    this.session = null;
    await this.sessionId();
  }

  async zone(domain: string): Promise<DnsZone> {
    const z = (await this.withSession("infoDnsZone", { domainname: domain })) as Record<
      string,
      unknown
    >;
    return {
      name: text(z.name) || domain,
      ttl: text(z.ttl),
      serial: text(z.serial),
      refresh: text(z.refresh),
      retry: text(z.retry),
      expire: text(z.expire),
      dnssec: z.dnssecstatus === true || z.dnssecstatus === "true",
    };
  }

  async records(domain: string): Promise<DnsRecord[]> {
    return recordsOf(await this.withSession("infoDnsRecords", { domainname: domain }));
  }

  /**
   * Sends changes with `updateDnsRecords`: new records without id, changed ones with id, deleted
   * ones with `deleterecord`. netcup answers with every record of the zone afterwards.
   */
  async update(domain: string, changes: readonly RecordChange[]): Promise<DnsRecord[]> {
    const dnsrecords = changes.map((c) => {
      if (c.kind === "delete") {
        const { id, hostname, type, priority, destination } = c.before;
        return { id, hostname, type, priority, destination, deleterecord: true };
      }
      const { hostname, type, priority, destination } = c.after;
      return {
        ...(c.kind === "change" ? { id: c.before.id } : {}),
        hostname,
        type,
        priority,
        destination,
        deleterecord: false,
      };
    });
    return recordsOf(
      await this.withSession("updateDnsRecords", {
        domainname: domain,
        dnsrecordset: { dnsrecords },
      }),
    );
  }
}

function recordsOf(responsedata: unknown): DnsRecord[] {
  const data = responsedata as { dnsrecords?: Record<string, unknown>[] } | undefined;
  return (data?.dnsrecords ?? []).map((r) => ({
    id: text(r.id),
    hostname: text(r.hostname),
    type: text(r.type),
    priority: text(r.priority),
    destination: text(r.destination),
    state: text(r.state),
  }));
}
