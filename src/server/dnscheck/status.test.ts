import type { DnsRecord, DnsZone } from "../../shared/types.ts";
import type { Answer, Lookup } from "./lookup.ts";
import { expectedForms, matches, queryName, zoneStatus } from "./status.ts";

const zone: DnsZone = {
  name: "example.org",
  ttl: "3600",
  serial: "2026121201",
  refresh: "28800",
  retry: "7200",
  expire: "1209600",
  dnssec: false,
};
const record = (hostname: string, type: string, destination: string, priority = ""): DnsRecord => ({
  id: `${hostname}-${type}-${destination}`,
  hostname,
  type,
  priority,
  destination,
  state: "yes",
});

/** Name servers and resolvers that answer from fixed tables: server → "name TYPE" → values. */
class TableLookup implements Lookup {
  readonly tables: Record<string, Record<string, string[]>>;
  constructor(tables: Record<string, Record<string, string[]>>) {
    this.tables = tables;
  }
  async nameservers() {
    return ["ns1.example.net", "ns2.example.net"];
  }
  async addresses(host: string) {
    return [host === "ns1.example.net" ? "192.0.2.1" : "192.0.2.2"];
  }
  async serial(server: string) {
    return server === "192.0.2.1" ? 2026121201 : 2026121200;
  }
  async query(server: string, name: string, type: string): Promise<Answer> {
    const table = this.tables[server];
    if (!table) return { ok: false, error: "ETIMEOUT" };
    return { ok: true, values: table[`${name} ${type}`] ?? [], ttl: 300 };
  }
}

const resolvers = [{ name: "Test", address: "198.51.100.9" }];

describe("the DNS status", () => {
  it("asks for the zone, hosts and wildcards", () => {
    expect(queryName("@", "example.org")).toBe("example.org");
    expect(queryName("www", "example.org")).toBe("www.example.org");
    expect(queryName("*", "example.org")).toBe("wildcard-check.example.org");
    expect(queryName("*.dev", "example.org")).toBe("wildcard-check.dev.example.org");
  });

  it("accepts names with and without the zone, and short IPv6", () => {
    expect(expectedForms(record("@", "MX", "mail.example.org", "10"), "example.org")).toEqual([
      "10 mail.example.org",
      "10 mail.example.org.example.org",
    ]);
    expect(expectedForms(record("www", "CNAME", "web.example.net.", ""), "example.org")).toEqual([
      "web.example.net",
    ]);
    expect(expectedForms(record("@", "AAAA", "2001:0db8:0:0:0:0:0:1"), "example.org")).toEqual([
      "2001:db8::1",
    ]);
    expect(expectedForms(record("@", "TXT", '"v=spf1 -all"'), "example.org")).toEqual([
      "v=spf1 -all",
    ]);
    expect(expectedForms(record("@", "CAA", '0 Issue "letsencrypt.org"'), "example.org")).toEqual([
      '0 issue "letsencrypt.org"',
    ]);
  });

  it("compares answers as sets", () => {
    const expected = [["192.0.2.10"], ["192.0.2.11"]];
    expect(matches(expected, { ok: true, values: ["192.0.2.11", "192.0.2.10"], ttl: 1 })).toBe(
      true,
    );
    expect(matches(expected, { ok: true, values: ["192.0.2.10"], ttl: 1 })).toBe(false);
    expect(matches(expected, { ok: false, error: "ETIMEOUT" })).toBeNull();
  });

  it("gives each set its stage", async () => {
    const lookup = new TableLookup({
      "192.0.2.1": {
        "www.example.org A": ["192.0.2.20"],
        "example.org A": ["192.0.2.10"],
      },
      "192.0.2.2": {
        "www.example.org A": ["192.0.2.20"],
        "example.org A": ["192.0.2.9"],
      },
      "198.51.100.9": {
        "www.example.org A": ["192.0.2.20"],
      },
    });
    const status = await zoneStatus({
      lookup,
      domain: "example.org",
      zone,
      records: [
        record("@", "A", "192.0.2.10"),
        record("www", "A", "192.0.2.20"),
        { ...record("new", "A", "192.0.2.30"), state: "pending" },
        record("@", "DS", "12345 13 2 abcdef"),
      ],
      resolvers,
      last: { at: 1_000_000, touched: new Set(["@ A", "old A"]) },
      deleted: [{ hostname: "old", type: "A" }],
      clock: () => 1_060_000,
    });
    const stage = Object.fromEntries(
      status.sets.map((s) => [`${s.hostname} ${s.type}`, s.checked ? s.stage : "unchecked"]),
    );
    expect(stage).toEqual({
      "@ A": "saved",
      "old A": "global",
      "new A": "queued",
      "@ DS": "unchecked",
      "www A": "global",
    });
    // Changed sets first.
    expect(status.sets.slice(0, 2).every((s) => s.changed)).toBe(true);
    expect(status.nameservers).toEqual([
      { name: "ns1.example.net", address: "192.0.2.1", serial: 2026121201 },
      { name: "ns2.example.net", address: "192.0.2.2", serial: 2026121200 },
    ]);
    expect(status.latestEverywhere).toBe(new Date(1_000_000 + 3_600_000).toISOString());
  });

  it("says a set is only on the name servers while a resolver lags or does not answer", async () => {
    const lookup = new TableLookup({
      "192.0.2.1": { "www.example.org A": ["192.0.2.20"] },
      "192.0.2.2": { "www.example.org A": ["192.0.2.20"] },
    });
    const status = await zoneStatus({
      lookup,
      domain: "example.org",
      zone,
      records: [record("www", "A", "192.0.2.20")],
      resolvers,
      last: null,
    });
    expect(status.sets[0]!.stage).toBe("nameservers");
    expect(status.sets[0]!.resolvers[0]!.match).toBeNull();
    expect(status.changedAt).toBeNull();
  });
});
