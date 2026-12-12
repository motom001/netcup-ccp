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

export class DemoDns implements DnsProvider {
  private readonly zones: Map<string, { zone: DnsZone; records: DnsRecord[] }>;
  private next = 5000;

  constructor(zones: Readonly<Record<string, ZoneAnswer>>) {
    this.zones = new Map(
      Object.entries(zones).map(([name, z]) => [
        name,
        { zone: { ...z.zone }, records: z.records.map((r) => ({ ...r })) },
      ]),
    );
  }

  private get(domain: string) {
    const z = this.zones.get(domain);
    if (!z) throw new Error(`demo zone ${domain} unknown`);
    return z;
  }

  async zone(domain: string): Promise<DnsZone> {
    return { ...this.get(domain).zone };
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
    return this.records(domain);
  }
}
