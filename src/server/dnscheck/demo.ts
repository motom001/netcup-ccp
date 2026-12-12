/**
 * DNS answers for the demo accounts: made-up name servers and the public resolvers, each a few seconds behind
 * the demo zone, so the status of a change can be watched moving from "saved" to "global". Made-up names and
 * documentation addresses only.
 */
import type { DemoDns } from "../netcup/dns.ts";
import type { Answer, Lookup } from "./lookup.ts";
import { expectedForms, queryName } from "./status.ts";

const NAMESERVERS: Record<string, { address: string; lagMs: number }> = {
  "ns1.example.net": { address: "192.0.2.53", lagMs: 4_000 },
  "ns2.example.net": { address: "198.51.100.53", lagMs: 7_000 },
  "ns3.example.net": { address: "2001:db8::53", lagMs: 10_000 },
};
const RESOLVER_LAG: Record<string, number> = {
  "8.8.8.8": 15_000,
  "1.1.1.1": 25_000,
  "9.9.9.9": 40_000,
  "208.67.222.222": 60_000,
};

export class DemoLookup implements Lookup {
  private readonly dnsOf: (domain: string) => DemoDns | null;
  private readonly clock: () => number;

  constructor(dnsOf: (domain: string) => DemoDns | null, clock: () => number = Date.now) {
    this.dnsOf = dnsOf;
    this.clock = clock;
  }

  private lag(server: string) {
    const ns = Object.values(NAMESERVERS).find((n) => n.address === server);
    return ns?.lagMs ?? RESOLVER_LAG[server] ?? 30_000;
  }

  /** The zone a name belongs to among the demo zones (longest match). */
  private zoneOf(name: string): string | null {
    const labels = name.toLowerCase().split(".");
    for (let i = 0; i < labels.length - 1; i++) {
      const zone = labels.slice(i).join(".");
      if (this.dnsOf(zone)?.versionAt(zone, 0)) return zone;
    }
    return null;
  }

  async nameservers(domain: string): Promise<string[]> {
    return this.dnsOf(domain) ? Object.keys(NAMESERVERS) : [];
  }

  async addresses(host: string): Promise<string[]> {
    const ns = NAMESERVERS[host];
    return ns ? [ns.address] : [];
  }

  async serial(server: string, zone: string): Promise<number | null> {
    return this.dnsOf(zone)?.versionAt(zone, this.clock() - this.lag(server))?.serial ?? null;
  }

  async query(server: string, name: string, type: string): Promise<Answer> {
    const zone = this.zoneOf(name);
    const version = zone
      ? this.dnsOf(zone)?.versionAt(zone, this.clock() - this.lag(server))
      : null;
    if (!zone || !version) return { ok: true, values: [], ttl: null };
    const values = version.records
      .filter(
        (r) => r.type.toUpperCase() === type && queryName(r.hostname, zone) === name.toLowerCase(),
      )
      .map((r) => expectedForms(r, zone)[0]!);
    return { ok: true, values, ttl: type === "A" || type === "AAAA" ? 300 : null };
  }
}
