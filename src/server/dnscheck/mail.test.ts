import type { Answer, Lookup } from "./lookup.ts";
import { mailCheck } from "./mail.ts";

/** A resolver that knows a few TXT and MX answers; everything else has no records. */
function fake(records: Record<string, readonly string[] | "fail">): Lookup {
  return {
    nameservers: async () => [],
    addresses: async () => [],
    serial: async () => null,
    query: async (_server, name, type): Promise<Answer> => {
      const found = records[`${name} ${type}`];
      if (found === "fail") return { ok: false, error: "ETIMEOUT" };
      return { ok: true, values: found ?? [], ttl: null };
    },
  };
}

async function check(records: Record<string, readonly string[] | "fail">, dnssec: boolean | null) {
  const result = await mailCheck({
    lookup: fake(records),
    resolver: "192.0.2.53",
    domain: "example.org",
    dnssec,
    clock: () => 0,
  });
  return Object.fromEntries(result.findings.map((f) => [f.check, f]));
}

describe("mail check", () => {
  it("is all good for a well set-up domain", async () => {
    const f = await check(
      {
        "example.org MX": ["20 mx2.example.net", "10 mx1.example.net"],
        "example.org TXT": ["some-verification=abc", "v=spf1 mx include:_spf.example.net -all"],
        "_dmarc.example.org TXT": ["v=DMARC1; p=reject; rua=mailto:dmarc@example.org"],
        "selector1._domainkey.example.org TXT": ["v=DKIM1; k=rsa; p=MIIBmadeup"],
      },
      true,
    );
    expect(f.mx).toMatchObject({
      tone: "good",
      values: ["10 mx1.example.net", "20 mx2.example.net"],
    });
    expect(f.spf).toMatchObject({ tone: "good", key: "mail.spf.ok" });
    expect(f.dkim).toMatchObject({ tone: "good", values: ["selector1._domainkey"] });
    expect(f.dmarc).toMatchObject({ tone: "good", key: "mail.dmarc.ok" });
    expect(f.dnssec).toMatchObject({ tone: "good" });
  });

  it("names what is missing", async () => {
    const f = await check({}, null);
    expect(f.mx).toMatchObject({ tone: "bad", key: "mail.mx.none" });
    expect(f.spf).toMatchObject({ tone: "warn", key: "mail.spf.none" });
    expect(f.dkim).toMatchObject({ tone: "warn", key: "mail.dkim.none" });
    expect(f.dkim!.values).toContain("default");
    expect(f.dmarc).toMatchObject({ tone: "warn", key: "mail.dmarc.none" });
    expect(f.dnssec).toBeUndefined();
  });

  it("finds broken SPF and DMARC records", async () => {
    const many = Array.from({ length: 11 }, (_, i) => `include:s${i}.example.net`).join(" ");
    expect((await check({ "example.org TXT": [`v=spf1 ${many} -all`] }, null)).spf).toMatchObject({
      tone: "bad",
      key: "mail.spf.lookups",
      count: 11,
    });
    expect((await check({ "example.org TXT": ["v=spf1 +all"] }, null)).spf!.key).toBe(
      "mail.spf.passAll",
    );
    expect((await check({ "example.org TXT": ["v=spf1 a", "v=spf1 mx"] }, null)).spf!.key).toBe(
      "mail.spf.several",
    );
    expect((await check({ "example.org TXT": ["v=spf1 mx"] }, null)).spf!.key).toBe(
      "mail.spf.noAll",
    );
    expect((await check({ "example.org TXT": ["v=spf1 mx ?all"] }, null)).spf!.key).toBe(
      "mail.spf.neutral",
    );
    expect(
      (await check({ "example.org TXT": ["v=spf1 redirect=_spf.example.net"] }, null)).spf!.key,
    ).toBe("mail.spf.ok");
    const dmarc = async (v: string) =>
      (await check({ "_dmarc.example.org TXT": [v] }, null)).dmarc!.key;
    expect(await dmarc("v=DMARC1; p=none; rua=mailto:d@example.org")).toBe("mail.dmarc.monitor");
    expect(await dmarc("v=DMARC1; p=quarantine")).toBe("mail.dmarc.okNoReports");
    expect(await dmarc("v=DMARC1; p=maybe")).toBe("mail.dmarc.invalid");
  });

  it("knows null MX, revoked DKIM keys and DNSSEC off", async () => {
    const f = await check(
      { "example.org MX": ["0 ."], "default._domainkey.example.org TXT": ["v=DKIM1; p="] },
      false,
    );
    expect(f.mx).toMatchObject({ tone: "info", key: "mail.mx.null" });
    expect(f.dkim).toMatchObject({ tone: "warn", key: "mail.dkim.revoked" });
    expect(f.dnssec).toMatchObject({ tone: "info", key: "mail.dnssec.off" });
  });

  it("says when the resolver does not answer", async () => {
    const f = await check({ "example.org MX": "fail" }, null);
    expect(f.mx).toMatchObject({ tone: "muted", key: "mail.noAnswer" });
  });
});
