/**
 * Where an account's DNS comes from: netcup's CCP API, or the made-up zones of a demo account,
 * changed in memory only (back to the start with the next restart).
 */
import type { RecordChange } from "../../shared/dns.ts";
import type { DnsRecord, DnsZone, ZoneAnswer } from "../../shared/types.ts";

export interface DnsProvider {
  zone(domain: string): Promise<DnsZone>;
  records(domain: string): Promise<DnsRecord[]>;
  /** Applies the changes and answers with every record of the zone afterwards. */
  update(domain: string, changes: readonly RecordChange[]): Promise<DnsRecord[]>;
}

export interface DemoVersion {
  readonly at: number;
  readonly serial: number;
  readonly records: readonly DnsRecord[];
}

export class DemoDns implements DnsProvider {
  private readonly zones: Map<
    string,
    { zone: DnsZone; records: DnsRecord[]; history: DemoVersion[] }
  >;
  private next = 5000;
  private readonly clock: () => number;

  constructor(zones: Readonly<Record<string, ZoneAnswer>>, clock: () => number = Date.now) {
    this.clock = clock;
    this.zones = new Map(
      Object.entries(zones).map(([name, z]) => [
        name,
        {
          zone: { ...z.zone },
          records: z.records.map((r) => ({ ...r })),
          history: [
            { at: Number.NEGATIVE_INFINITY, serial: Number(z.zone.serial), records: z.records },
          ],
        },
      ]),
    );
  }

  /** The zone as it was at a time: what a server that is `lag` behind still answers. */
  versionAt(domain: string, at: number): DemoVersion | null {
    const z = this.zones.get(domain);
    if (!z) return null;
    return [...z.history].reverse().find((v) => v.at <= at) ?? z.history[0]!;
  }

  private get(domain: string) {
    const z = this.zones.get(domain);
    if (!z) throw new Error(`demo zone ${domain} unknown`);
    return z;
  }

  async zone(domain: string): Promise<DnsZone> {
    return { ...this.get(domain).zone, api: "demo" };
  }

  async records(domain: string): Promise<DnsRecord[]> {
    return this.get(domain).records.map((r) => ({ ...r }));
  }

  async update(domain: string, changes: readonly RecordChange[]): Promise<DnsRecord[]> {
    const z = this.get(domain);
    let records = [...z.records];
    for (const c of changes) {
      if (c.kind === "delete") records = records.filter((r) => r.id !== c.before.id);
      else if (c.kind === "change") {
        records = records.map((r) =>
          r.id === c.before.id ? { ...r, ...c.after, id: r.id, state: "yes" } : r,
        );
      } else records.push({ ...c.after, id: String(this.next++), state: "yes" });
    }
    z.records = records;
    z.zone = { ...z.zone, serial: String(Number(z.zone.serial) + 1) };
    z.history.push({ at: this.clock(), serial: Number(z.zone.serial), records });
    return this.records(domain);
  }
}
