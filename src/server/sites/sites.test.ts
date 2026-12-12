import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { SiteMonitor } from "./monitor.ts";
import { NodeProbe, verdict, type Probe, type SiteProbe } from "./probe.ts";
import { siteUrl } from "./url.ts";

const DAY = 24 * 60 * 60_000;
const NOW = Date.parse("2026-12-12T12:00:00Z");
const cert = (days: number, problem: string | null = null) => ({
  validTo: new Date(NOW + days * DAY + 1000).toISOString(),
  issuer: "Example CA",
  problem,
});
const answer = (more: Partial<SiteProbe>): SiteProbe => ({
  status: 200,
  ms: 100,
  redirect: null,
  error: null,
  tls: cert(60),
  ...more,
});

describe("website addresses", () => {
  it("normalizes and refuses", () => {
    expect(siteUrl("example.org")).toBe("https://example.org/");
    expect(siteUrl(" http://www.example.net/shop#top ")).toBe("http://www.example.net/shop");
    expect(siteUrl("HTTPS://Example.COM")).toBe("https://example.com/");
    expect(siteUrl("ftp://example.org")).toBeNull();
    expect(siteUrl("https://user:pw@example.org")).toBeNull();
    expect(siteUrl("not a site")).toBeNull();
    expect(siteUrl("")).toBeNull();
  });
});

describe("website verdicts", () => {
  const key = (p: SiteProbe, url = "https://example.org/") => verdict(url, p, NOW).key;
  it("names the worst first", () => {
    expect(key(answer({}))).toBe("sites.ok");
    expect(key(answer({ status: 301, redirect: "https://www.example.org/" }))).toBe("sites.ok");
    expect(key(answer({ status: null, error: "ECONNREFUSED", tls: null }))).toBe("sites.down");
    expect(key(answer({ status: 503 }))).toBe("sites.serverError");
    expect(key(answer({ tls: cert(-2, "CERT_HAS_EXPIRED") }))).toBe("sites.tls.expired");
    expect(key(answer({ tls: cert(30, "ERR_TLS_CERT_ALTNAME_INVALID") }))).toBe(
      "sites.tls.untrusted",
    );
    expect(key(answer({ status: 404, tls: cert(5) }))).toBe("sites.tls.expiring");
    expect(key(answer({ status: 404 }))).toBe("sites.clientError");
    expect(key(answer({ tls: null }), "http://example.org/")).toBe("sites.noTls");
  });

  it("counts the days left", () => {
    const judged = verdict("https://example.org/", answer({ tls: cert(13) }), NOW);
    expect(judged).toMatchObject({ tone: "warn", values: { days: 13 }, daysLeft: 13 });
    expect(verdict("https://example.org/", answer({ tls: cert(14) }), NOW).tone).toBe("good");
  });
});

describe("site monitor", () => {
  it("keeps when a verdict began, and forgets sites no longer listed", async () => {
    let now = NOW;
    let down = false;
    const probe: Probe = {
      probe: async () =>
        down ? answer({ status: null, error: "timeout", tls: null }) : answer({}),
    };
    const monitor = new SiteMonitor(() => now);
    const owner = { id: "a", sites: ["https://example.org/", "https://example.net/"], probe };
    await monitor.check(owner);
    now += 60_000;
    const [again] = await monitor.check(owner);
    expect(again!.since).toBe(new Date(NOW).toISOString());
    down = true;
    now += 60_000;
    const [broken] = await monitor.check(owner);
    expect(broken).toMatchObject({ tone: "bad", since: new Date(now).toISOString() });
    await monitor.check({ ...owner, sites: ["https://example.net/"] });
    expect(monitor.results(owner).map((r) => r.url)).toEqual(["https://example.net/"]);
  });
});

describe("asking a website", () => {
  it("reads status, time and redirect, and names a refusal", async () => {
    const server = createServer((req, res) => {
      if (req.url === "/old") res.writeHead(301, { location: "/new" }).end();
      else res.writeHead(200).end("ok");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    try {
      const probe = new NodeProbe({ timeoutMs: 2000 });
      expect(await probe.probe(`http://127.0.0.1:${port}/`)).toMatchObject({
        status: 200,
        error: null,
        tls: null,
      });
      expect(await probe.probe(`http://127.0.0.1:${port}/old`)).toMatchObject({
        status: 301,
        redirect: "/new",
      });
    } finally {
      await new Promise((done) => server.close(done));
    }
    const refused = await new NodeProbe({ timeoutMs: 2000 }).probe(`http://127.0.0.1:${port}/`);
    expect(refused).toMatchObject({ status: null, error: "ECONNREFUSED" });
  });
});
