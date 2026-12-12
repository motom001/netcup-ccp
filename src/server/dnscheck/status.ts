/**
 * Has a change arrived? For every record set of a zone: what netcup says, what each of the zone's name servers
 * answers, and what public resolvers answer. Sets touched by the last change come first.
 */
import type {
  DnsRecord,
  DnsZone,
  PublishStage,
  RecordSetStatus,
  ServerAnswer,
  ZoneStatus,
} from "../../shared/types.ts";
import { CHECKED_TYPES, canonicalIpv6, type Answer, type Lookup } from "./lookup.ts";

export interface Resolver {
  readonly name: string;
  readonly address: string;
}

/** The public resolvers asked by default; DNS_RESOLVERS overrides them ("Name=address,…"). */
export const DEFAULT_RESOLVERS: readonly Resolver[] = [
  { name: "Google", address: "8.8.8.8" },
  { name: "Cloudflare", address: "1.1.1.1" },
  { name: "Quad9", address: "9.9.9.9" },
  { name: "OpenDNS", address: "208.67.222.222" },
];

/** What the panel sent last for a zone. */
export interface LastChange {
  readonly at: number;
  /** "hostname type" of every set touched. */
  readonly touched: ReadonlySet<string>;
}

const key = (hostname: string, type: string) => `${hostname.toLowerCase()} ${type.toUpperCase()}`;
const bare = (name: string) => name.replace(/\.$/u, "").toLowerCase();
const unquote = (s: string) => s.trim().replace(/^"(.*)"$/su, "$1");

/** The name to ask for: "@" is the zone, "*" a made-up label under it. */
export function queryName(hostname: string, domain: string): string {
  const h = hostname.trim().toLowerCase();
  if (h === "@" || h === "") return domain;
  return `${h.replace(/^\*(?=\.|$)/u, "wildcard-check")}.${domain}`;
}

/** Ways a record's destination may be answered (a name without a final dot may be meant relative to the zone). */
function nameForms(destination: string, domain: string): string[] {
  const d = destination.trim();
  if (d === "@") return [domain];
  if (d.endsWith(".")) return [bare(d)];
  return [bare(d), `${bare(d)}.${domain}`];
}

/** The answers a record allows, each as one of several forms. */
export function expectedForms(record: DnsRecord, domain: string): string[] {
  const dest = record.destination.trim();
  switch (record.type.toUpperCase()) {
    case "A":
      return [dest];
    case "AAAA":
      return [canonicalIpv6(dest)];
    case "CNAME":
    case "NS":
      return nameForms(dest, domain);
    case "MX":
      return nameForms(dest, domain).map((n) => `${record.priority} ${n}`);
    case "TXT":
      return [unquote(dest)];
    case "SRV": {
      const [weight = "", port = "", target = ""] = dest.split(/\s+/u);
      return nameForms(target, domain).map((n) => `${record.priority} ${weight} ${port} ${n}`);
    }
    case "CAA": {
      const [flag = "0", tag = "", ...value] = dest.split(/\s+/u);
      return [`${flag} ${tag.toLowerCase()} "${unquote(value.join(" "))}"`];
    }
    default:
      return [dest];
  }
}

/** Does an answer hold exactly the records expected? */
export function matches(expected: readonly string[][], answer: Answer): boolean | null {
  if (!answer.ok) return null;
  if (answer.values.length !== expected.length) return false;
  const left = [...answer.values];
  for (const forms of expected) {
    const i = left.findIndex((v) => forms.includes(v));
    if (i < 0) return false;
    left.splice(i, 1);
  }
  return true;
}

const serverAnswer = (
  name: string,
  address: string,
  expected: readonly string[][],
  answer: Answer,
): ServerAnswer => ({
  name,
  address,
  match: matches(expected, answer),
  values: answer.ok ? answer.values : [],
  error: answer.ok ? null : answer.error,
  ttl: answer.ok ? answer.ttl : null,
});

export async function zoneStatus(options: {
  readonly lookup: Lookup;
  readonly domain: string;
  readonly zone: DnsZone;
  readonly records: readonly DnsRecord[];
  readonly resolvers: readonly Resolver[];
  readonly last: LastChange | null;
  /** Sets deleted with the last change: they must vanish. */
  readonly deleted?: readonly { readonly hostname: string; readonly type: string }[];
  readonly clock?: () => number;
}): Promise<ZoneStatus> {
  const { lookup, domain, zone, records, resolvers, last } = options;
  const now = (options.clock ?? Date.now)();

  const hosts = await lookup.nameservers(domain);
  const nameservers = (
    await Promise.all(
      hosts.map(async (host) => {
        const [address] = await lookup.addresses(host);
        return address ? { name: host, address } : null;
      }),
    )
  ).filter((n): n is { name: string; address: string } => n !== null);
  const serials = await Promise.all(nameservers.map((n) => lookup.serial(n.address, domain)));

  // Group the records by host and type; add sets deleted with the last change.
  const groups = new Map<string, { hostname: string; type: string; records: DnsRecord[] }>();
  for (const r of records) {
    const k = key(r.hostname, r.type);
    const g = groups.get(k) ?? {
      hostname: r.hostname.toLowerCase(),
      type: r.type.toUpperCase(),
      records: [],
    };
    g.records.push(r);
    groups.set(k, g);
  }
  for (const d of options.deleted ?? []) {
    const k = key(d.hostname, d.type);
    if (!groups.has(k))
      groups.set(k, {
        hostname: d.hostname.toLowerCase(),
        type: d.type.toUpperCase(),
        records: [],
      });
  }

  const sets = await Promise.all(
    [...groups.entries()].map(async ([k, g]): Promise<RecordSetStatus> => {
      const expectedForms_ = g.records.map((r) => expectedForms(r, domain));
      const expected = expectedForms_.map((f) => f[0]!);
      const changed = last?.touched.has(k) ?? false;
      const checked = (CHECKED_TYPES as readonly string[]).includes(g.type);
      const queued = g.records.some((r) => r.state !== "" && r.state.toLowerCase() !== "yes");
      if (!checked) {
        return {
          hostname: g.hostname,
          type: g.type,
          expected,
          changed,
          checked,
          stage: queued ? "queued" : "saved",
          nameservers: [],
          resolvers: [],
        };
      }
      const name = queryName(g.hostname, domain);
      const [ns, pub] = await Promise.all([
        Promise.all(
          nameservers.map(async (n) =>
            serverAnswer(
              n.name,
              n.address,
              expectedForms_,
              await lookup.query(n.address, name, g.type),
            ),
          ),
        ),
        Promise.all(
          resolvers.map(async (r) =>
            serverAnswer(
              r.name,
              r.address,
              expectedForms_,
              await lookup.query(r.address, name, g.type),
            ),
          ),
        ),
      ]);
      const all = (list: readonly ServerAnswer[]) =>
        list.length > 0 && list.every((a) => a.match === true);
      const stage: PublishStage = queued
        ? "queued"
        : !all(ns)
          ? "saved"
          : all(pub)
            ? "global"
            : "nameservers";
      return {
        hostname: g.hostname,
        type: g.type,
        expected,
        changed,
        checked,
        stage,
        nameservers: ns,
        resolvers: pub,
      };
    }),
  );
  sets.sort(
    (a, b) =>
      Number(b.changed) - Number(a.changed) ||
      a.hostname.localeCompare(b.hostname) ||
      a.type.localeCompare(b.type),
  );

  const ttl = Number(zone.ttl);
  return {
    checkedAt: new Date(now).toISOString(),
    serial: zone.serial,
    nameservers: nameservers.map((n, i) => ({ ...n, serial: serials[i] ?? null })),
    resolvers: resolvers.map((r) => ({ name: r.name, address: r.address })),
    changedAt: last ? new Date(last.at).toISOString() : null,
    latestEverywhere:
      last && Number.isFinite(ttl) ? new Date(last.at + ttl * 1000).toISOString() : null,
    sets,
  };
}
