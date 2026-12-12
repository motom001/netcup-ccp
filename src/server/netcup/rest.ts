/**
 * Client of netcup's REST API (https://api.netcup.com/v1, OpenAPI at /v1/openapi.json): one API key
 * as bearer token, no session, no customer number.
 *
 * DNS works there only for domains on netcup's CloudDNS (`isDnsManaged`); domains on the older name
 * servers still need the CCP API. The records of a zone live in revisions; a changeset with
 * `autoCommit` creates and commits a new one. The current revision is the newest that is not a draft.
 */
import type { RecordChange } from "../../shared/dns.ts";
import type { DnsRecord, DnsZone } from "../../shared/types.ts";
import type { Fetch } from "./ccp.ts";
import { CcpError } from "./errors.ts";
import { isRateLimit, type RateGuard } from "./limit.ts";

export const REST_ENDPOINT = "https://api.netcup.com/v1";
const TIMEOUT_MS = 20_000;
/** How long the domain list is trusted. */
const DOMAINS_MS = 5 * 60_000;
/** netcup takes at most 50 entries per page. */
const PER_PAGE = 50;
/** At most this many pages of a list (2000 entries). */
const MAX_PAGES = 40;
/** How long the current revision is trusted (zone and records are asked together). */
const REVISION_MS = 3_000;
/** Without a TTL on hand, new records get this one (seconds). */
export const DEFAULT_TTL = 3600;

/** A key of the REST API is 64 characters long; legacy CCP keys are shorter. */
export const isRestKey = (key: string) => key.trim().length === 64;

export interface RestDomain {
  readonly id: number;
  readonly fqdn: string;
  readonly isDnsManaged: boolean;
}

interface Revision {
  readonly identifier: string;
  readonly createdAt: string;
  readonly modifiedAt: string;
  readonly state: string;
  readonly serial: number | null;
}

interface RestRecord {
  readonly identifier: string;
  readonly name: string;
  readonly type: string;
  readonly rdata: string;
  readonly ttl: number | null;
  readonly immutable: boolean;
}

interface Envelope<T> {
  readonly success: boolean;
  readonly errors?: readonly { readonly code: string; readonly message: string }[];
  readonly meta?: {
    readonly pagination?: { readonly nextPage?: number | null; readonly lastPage?: number };
  } | null;
  readonly result: T;
}

/** The REST answer said "nothing there" (netcup answers an empty list with 404). */
class NotThere extends CcpError {}

/** States of a revision that do not hold the live records (yet). */
const NOT_LIVE = /draft|open|uncommit|discard|delet|fail|reject|cancel/iu;
/** States of a revision on its way out: the records show as queued. */
const ON_ITS_WAY = /pend|queue|process|progress|wait|deploying/iu;

/** Splits the REST record data into the panel's priority and destination (MX and SRV). */
export function fromRdata(type: string, rdata: string): { priority: string; destination: string } {
  const t = type.toUpperCase();
  if (t === "MX" || t === "SRV") {
    const [priority = "", ...rest] = rdata.trim().split(/\s+/u);
    return { priority, destination: rest.join(" ") };
  }
  return { priority: "", destination: rdata };
}

/** The REST record data of a record in the panel's form. */
export function toRdata(record: { type: string; priority: string; destination: string }): string {
  const t = record.type.toUpperCase();
  return t === "MX" || t === "SRV"
    ? `${record.priority.trim()} ${record.destination.trim()}`
    : record.destination.trim();
}

/**
 * The key without what copying may bring along: spaces, line breaks, zero-width or other invisible
 * characters. Keys are plain ASCII.
 */
export const cleanKey = (key: string) => key.replace(/[^\x21-\x7e]/gu, "");

export class RestClient {
  private domainList: { at: number; domains: RestDomain[] } | null = null;
  /** The current revision per domain id, for a few seconds (zone and records come together). */
  private revisions = new Map<number, { at: number; revision: Promise<Revision | null> }>();
  private readonly apiKey: string;
  private readonly options: {
    readonly fetch?: Fetch;
    readonly endpoint?: string;
    readonly clock?: () => number;
    readonly guard?: RateGuard;
  };

  constructor(
    apiKey: string,
    options: {
      readonly fetch?: Fetch;
      readonly endpoint?: string;
      readonly clock?: () => number;
      readonly guard?: RateGuard;
    } = {},
  ) {
    this.apiKey = cleanKey(apiKey);
    this.options = options;
  }

  private get clock() {
    return this.options.clock ?? Date.now;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<Envelope<T>> {
    const fetch = this.options.fetch ?? globalThis.fetch;
    this.options.guard?.before();
    if (this.apiKey === "") throw new CcpError("The API key is empty", 0);
    let url = `${this.options.endpoint ?? REST_ENDPOINT}${path}`;
    let response: Response;
    // Redirects are followed here, so the key goes along (fetch drops it on another origin), but
    // only to netcup's API host over https.
    for (let hop = 0; ; hop++) {
      try {
        response = await fetch(url, {
          method,
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            Accept: "application/json",
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          redirect: "manual",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        throw new CcpError(`netcup is not reachable: ${(error as Error).message}`, 0);
      }
      const location = response.headers.get("location");
      if (response.status < 300 || response.status >= 400 || !location) break;
      const next = new URL(location, url);
      if (hop >= 3 || next.protocol !== "https:" || next.host !== new URL(url).host) {
        throw new CcpError(`netcup redirected to ${next.origin}${next.pathname}`, response.status);
      }
      url = next.href;
    }
    if (response.status === 204) return { success: true, result: null as T };
    const answer = (await response.json().catch(() => null)) as Envelope<T> | null;
    const errors = answer?.errors ?? [];
    const message = errors.map((e) => [e.code, e.message].filter(Boolean).join(": ")).join(" – ");
    if (this.options.guard && isRateLimit(response.status, message)) {
      throw this.options.guard.refused();
    }
    if (response.status === 404 && errors.some((e) => e.code === "resourceDoesNotExist")) {
      throw new NotThere(message, 404);
    }
    if (!response.ok || !answer || answer.success === false) {
      // Say which key went out (length and end only), so a wrong or cut key shows.
      const sent = errors.some((e) => e.code === "authenticationError")
        ? ` (key sent: ${this.apiKey.length} characters, ending …${this.apiKey.slice(-4)})`
        : "";
      throw new CcpError(
        `${message || `netcup answered HTTP ${response.status}`}${sent}`,
        response.status,
      );
    }
    return answer;
  }

  /** All pages of a list; an empty list is fine. */
  private async list<T>(path: string): Promise<T[]> {
    const all: T[] = [];
    const join = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= MAX_PAGES; page++) {
      let answer: Envelope<T[]>;
      try {
        answer = await this.call<T[]>("GET", `${path}${join}page=${page}&perPage=${PER_PAGE}`);
      } catch (error) {
        if (error instanceof NotThere) break;
        throw error;
      }
      all.push(...(answer.result ?? []));
      const pages = answer.meta?.pagination;
      // netcup answers nextPage 1 on the last page too, so lastPage decides; without paging data
      // a short page is the last one.
      if (
        pages?.lastPage !== undefined
          ? page >= pages.lastPage
          : (answer.result ?? []).length < PER_PAGE
      ) {
        break;
      }
    }
    return all;
  }

  /** Checks the key: lists the domains. */
  async check(): Promise<void> {
    this.domainList = null;
    await this.domains();
  }

  /** The domains of the customer account (kept a few minutes). */
  async domains(): Promise<RestDomain[]> {
    const now = this.clock();
    if (this.domainList && this.domainList.at > now - DOMAINS_MS) return this.domainList.domains;
    const domains = (await this.list<RestDomain>("/domain")).map((d) => ({
      id: d.id,
      fqdn: d.fqdn.toLowerCase().replace(/\.$/u, ""),
      isDnsManaged: d.isDnsManaged === true,
    }));
    this.domainList = { at: now, domains };
    return domains;
  }

  /** The domain at netcup, or `null` when the account has none of that name. */
  async domain(fqdn: string): Promise<RestDomain | null> {
    return (await this.domains()).find((d) => d.fqdn === fqdn.toLowerCase()) ?? null;
  }

  private async managed(fqdn: string): Promise<RestDomain> {
    const d = await this.domain(fqdn);
    if (!d) throw new CcpError(`${fqdn} is not in this customer account`, 404);
    if (!d.isDnsManaged) throw new CcpError(`${fqdn} is not on netcup's CloudDNS`, 0);
    return d;
  }

  /** The revision holding the live records: the newest that is not a draft. */
  private current(id: number): Promise<Revision | null> {
    const now = this.clock();
    const known = this.revisions.get(id);
    if (known && known.at > now - REVISION_MS) return known.revision;
    const revision = this.list<Revision>(`/domain/${id}/dns/revision`).then((revisions) => {
      const newest = [...revisions].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return newest.find((r) => !NOT_LIVE.test(r.state)) ?? newest[0] ?? null;
    });
    revision.catch(() => this.revisions.delete(id));
    this.revisions.set(id, { at: now, revision });
    return revision;
  }

  async zone(fqdn: string): Promise<DnsZone> {
    const d = await this.managed(fqdn);
    const revision = await this.current(d.id);
    return {
      name: d.fqdn,
      ttl: "",
      serial:
        revision?.serial === null || revision?.serial === undefined ? "" : String(revision.serial),
      refresh: "",
      retry: "",
      expire: "",
      dnssec: false,
      api: "rest",
      ...(revision ? { revision: { id: revision.identifier, state: revision.state } } : {}),
    };
  }

  async records(fqdn: string): Promise<DnsRecord[]> {
    const d = await this.managed(fqdn);
    const revision = await this.current(d.id);
    if (!revision) return [];
    const state = ON_ITS_WAY.test(revision.state) ? revision.state : "yes";
    const records = await this.list<RestRecord>(
      `/domain/${d.id}/dns/revision/${encodeURIComponent(revision.identifier)}/record`,
    );
    return records.map((r) => ({
      id: r.identifier,
      hostname: r.name,
      type: r.type.toUpperCase(),
      ...fromRdata(r.type, r.rdata),
      state,
      ttl: r.ttl === null ? "" : String(r.ttl),
      ...(r.immutable ? { immutable: true } : {}),
    }));
  }

  /**
   * One changeset, committed at once: a changed record is deleted and created anew with its TTL;
   * a new record takes the TTL most records of the zone have.
   */
  async update(fqdn: string, changes: readonly RecordChange[]): Promise<DnsRecord[]> {
    const d = await this.managed(fqdn);
    const current = await this.records(fqdn);
    const ttls = current.map((r) => Number(r.ttl)).filter((t) => Number.isInteger(t) && t > 0);
    const usual = mostCommon(ttls) ?? DEFAULT_TTL;
    const input = (
      r: { hostname: string; type: string; priority: string; destination: string },
      ttl: number,
    ) => ({
      name: r.hostname.trim() || "@",
      type: r.type.toUpperCase(),
      rdata: toRdata(r),
      ttl,
    });
    const ttlOf = (r: DnsRecord) => (Number(r.ttl) > 0 ? Number(r.ttl) : usual);
    const remove = changes.flatMap((c) =>
      c.kind === "add" ? [] : [input(c.before, ttlOf(c.before))],
    );
    const create = changes.flatMap((c) =>
      c.kind === "delete" ? [] : [input(c.after, c.kind === "change" ? ttlOf(c.before) : usual)],
    );
    this.revisions.delete(d.id);
    await this.call("POST", `/domain/${d.id}/changeset`, {
      autoCommit: true,
      strict: true,
      create: create.length > 0 ? create : null,
      delete: remove.length > 0 ? remove : null,
    });
    this.revisions.delete(d.id);
    return this.records(fqdn);
  }
}

function mostCommon(values: readonly number[]): number | null {
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: number | null = null;
  for (const [v, n] of counts) if (best === null || n > counts.get(best)!) best = v;
  return best;
}
