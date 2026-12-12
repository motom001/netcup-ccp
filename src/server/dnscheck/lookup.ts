/**
 * Asking DNS servers directly: the name servers responsible for a domain (netcup's) and public resolvers. Plain
 * DNS over UDP/TCP port 53 through Node's resolver (c-ares), one server per question, short timeouts.
 */
import { promises as dns } from "node:dns";

/** What one server says about one name and type. */
export type Answer =
  | { readonly ok: true; readonly values: readonly string[]; readonly ttl: number | null }
  | { readonly ok: false; readonly error: string };

export interface Lookup {
  /** Host names of the name servers of a domain (asked through the system's resolver). */
  nameservers(domain: string): Promise<string[]>;
  /** Addresses of a host (IPv4 first). */
  addresses(host: string): Promise<string[]>;
  /** The SOA serial a server gives for the zone, or `null` when it does not answer. */
  serial(server: string, zone: string): Promise<number | null>;
  /** The values of one record set as one server answers them; no records = empty list. */
  query(server: string, name: string, type: string): Promise<Answer>;
}

/** Types this check can ask for; others show as "not checked". */
export const CHECKED_TYPES = ["A", "AAAA", "CNAME", "MX", "TXT", "NS", "SRV", "CAA"] as const;

const EMPTY = new Set(["ENODATA", "ENOTFOUND"]);
const bare = (name: string) => name.replace(/\.$/u, "").toLowerCase();

/** IPv6 in its short form, the way resolvers answer it. */
export function canonicalIpv6(ip: string): string {
  try {
    return new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  } catch {
    return ip.toLowerCase();
  }
}

export class NodeLookup implements Lookup {
  private readonly timeout: number;

  constructor(options: { readonly timeoutMs?: number } = {}) {
    this.timeout = options.timeoutMs ?? 2500;
  }

  private resolver(server?: string) {
    const r = new dns.Resolver({ timeout: this.timeout, tries: 2 });
    if (server) r.setServers([server]);
    return r;
  }

  async nameservers(domain: string): Promise<string[]> {
    try {
      return (await this.resolver().resolveNs(domain)).map(bare).sort();
    } catch {
      return [];
    }
  }

  async addresses(host: string): Promise<string[]> {
    const r = this.resolver();
    const [v4, v6] = await Promise.all([
      r.resolve4(host).catch(() => [] as string[]),
      r.resolve6(host).catch(() => [] as string[]),
    ]);
    return [...v4, ...v6];
  }

  async serial(server: string, zone: string): Promise<number | null> {
    try {
      return (await this.resolver(server).resolveSoa(zone)).serial;
    } catch {
      return null;
    }
  }

  async query(server: string, name: string, type: string): Promise<Answer> {
    const r = this.resolver(server);
    try {
      switch (type) {
        case "A": {
          const a = await r.resolve4(name, { ttl: true });
          return { ok: true, values: a.map((x) => x.address), ttl: minTtl(a) };
        }
        case "AAAA": {
          const a = await r.resolve6(name, { ttl: true });
          return { ok: true, values: a.map((x) => canonicalIpv6(x.address)), ttl: minTtl(a) };
        }
        case "CNAME":
          return { ok: true, values: (await r.resolveCname(name)).map(bare), ttl: null };
        case "NS":
          return { ok: true, values: (await r.resolveNs(name)).map(bare), ttl: null };
        case "MX":
          return {
            ok: true,
            values: (await r.resolveMx(name)).map((m) => `${m.priority} ${bare(m.exchange)}`),
            ttl: null,
          };
        case "TXT":
          return { ok: true, values: (await r.resolveTxt(name)).map((t) => t.join("")), ttl: null };
        case "SRV":
          return {
            ok: true,
            values: (await r.resolveSrv(name)).map(
              (s) => `${s.priority} ${s.weight} ${s.port} ${bare(s.name)}`,
            ),
            ttl: null,
          };
        case "CAA":
          return {
            ok: true,
            values: (await r.resolveCaa(name)).map((c) => {
              const { critical, ...rest } = c as Record<string, unknown> & { critical: number };
              const [tag, value] = Object.entries(rest)[0] ?? ["", ""];
              return `${critical} ${tag} "${String(value)}"`;
            }),
            ttl: null,
          };
        default:
          return { ok: false, error: "type" };
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "ERROR";
      if (EMPTY.has(code)) return { ok: true, values: [], ttl: null };
      return { ok: false, error: code };
    }
  }
}

const minTtl = (list: readonly { ttl: number }[]) =>
  list.length === 0 ? null : Math.min(...list.map((x) => x.ttl));
