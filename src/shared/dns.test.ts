import { changesOf, fingerprint, recordProblem } from "./dns.ts";
import type { DnsRecord } from "./types.ts";

const rec = (
  id: string,
  hostname: string,
  type: string,
  destination: string,
  priority = "0",
): DnsRecord => ({
  id,
  hostname,
  type,
  priority,
  destination,
  state: "yes",
});

describe("recordProblem", () => {
  it.each([
    [{ hostname: "@", type: "A", priority: "", destination: "192.0.2.1" }, null],
    [{ hostname: "www", type: "aaaa", priority: "", destination: "2001:db8::1" }, null],
    [{ hostname: "_dmarc", type: "TXT", priority: "", destination: "v=DMARC1; p=none" }, null],
    [{ hostname: "*.dev", type: "CNAME", priority: "", destination: "example.org." }, null],
    [{ hostname: "@", type: "MX", priority: "10", destination: "mail.example.org." }, null],
    [{ hostname: "@", type: "A", priority: "", destination: "192.0.2.300" }, "dns.error.ipv4"],
    [{ hostname: "@", type: "AAAA", priority: "", destination: "2001:db8:::1" }, "dns.error.ipv6"],
    [{ hostname: "@", type: "AAAA", priority: "", destination: "192.0.2.1" }, "dns.error.ipv6"],
    [
      { hostname: "@", type: "CNAME", priority: "", destination: "example.org." },
      "dns.error.cnameAtApex",
    ],
    [
      { hostname: "@", type: "MX", priority: "", destination: "mail.example.org." },
      "dns.error.priority",
    ],
    [
      { hostname: "bad host", type: "A", priority: "", destination: "192.0.2.1" },
      "dns.error.hostname",
    ],
    [{ hostname: "@", type: "SPF", priority: "", destination: "x" }, "dns.error.type"],
    [{ hostname: "@", type: "TXT", priority: "", destination: " " }, "dns.error.destination"],
  ])("%o → %s", (record, problem) => {
    expect(recordProblem(record)).toBe(problem);
  });
});

describe("changesOf", () => {
  const current = [
    rec("1", "@", "A", "192.0.2.1"),
    rec("2", "www", "CNAME", "example.org."),
    rec("3", "@", "MX", "mail.example.org.", "10"),
  ];

  it("finds new, changed and deleted records and ignores the untouched", () => {
    const changes = changesOf(current, [
      { id: "1", hostname: "@", type: "A", priority: "", destination: "192.0.2.2" },
      { id: "3", hostname: "@", type: "MX", priority: "10", destination: "mail.example.org." },
      { hostname: "cloud", type: "A", priority: "", destination: "192.0.2.9" },
    ]);
    expect(changes?.map((c) => c.kind)).toEqual(["change", "add", "delete"]);
    expect(changes?.[2]).toMatchObject({ kind: "delete", before: { id: "2" } });
  });

  it("does not count a priority on types without one, nor the case of the type", () => {
    expect(
      changesOf(current, [
        { id: "1", hostname: "@", type: "a", priority: "5", destination: "192.0.2.1" },
        { id: "2", hostname: "WWW", type: "CNAME", priority: "", destination: "example.org." },
        { id: "3", hostname: "@", type: "MX", priority: "10", destination: "mail.example.org." },
      ]),
    ).toEqual([]);
  });

  it("refuses ids netcup does not know, or one id twice", () => {
    const r = { hostname: "@", type: "A", priority: "", destination: "192.0.2.1" };
    expect(changesOf(current, [{ ...r, id: "99" }])).toBeNull();
    expect(
      changesOf(current, [
        { ...r, id: "1" },
        { ...r, id: "1" },
      ]),
    ).toBeNull();
  });
});

describe("fingerprint", () => {
  it("changes with any record and not with the order", () => {
    const a = [rec("1", "@", "A", "192.0.2.1"), rec("2", "www", "A", "192.0.2.2")];
    expect(fingerprint(a)).toBe(fingerprint([...a].reverse()));
    expect(fingerprint(a)).not.toBe(fingerprint([a[0]!, rec("2", "www", "A", "192.0.2.3")]));
  });
});
