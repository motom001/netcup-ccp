import { Accounts, AccountDns } from "../accounts.ts";
import { CcpClient } from "./ccp.ts";
import { RateGuard, RateLimited } from "./limit.ts";
import { createServer } from "node:http";
import { createServer as createRawServer } from "node:net";
import type { AddressInfo } from "node:net";
import { RestClient, cleanKey, fromRdata, isRestKey, toRdata } from "./rest.ts";

const KEY = "k".repeat(64);

/** A made-up REST API: two domains, one on CloudDNS with two revisions. */
function fakeRest() {
  const calls: { method: string; path: string; body: unknown; auth: string | null }[] = [];
  let records = [
    { identifier: "r1", name: "@", type: "A", rdata: "192.0.2.10", ttl: 300, immutable: false },
    {
      identifier: "r2",
      name: "@",
      type: "MX",
      rdata: "10 mail.example.org.",
      ttl: 3600,
      immutable: false,
    },
    {
      identifier: "r3",
      name: "@",
      type: "NS",
      rdata: "ns1.example.net.",
      ttl: 3600,
      immutable: true,
    },
  ];
  const revisions = [
    {
      identifier: "old",
      createdAt: "2026-12-01T10:00:00Z",
      modifiedAt: "",
      state: "committed",
      serial: 1,
    },
    {
      identifier: "live",
      createdAt: "2026-12-10T10:00:00Z",
      modifiedAt: "",
      state: "committed",
      serial: 2,
    },
    {
      identifier: "draft",
      createdAt: "2026-12-11T10:00:00Z",
      modifiedAt: "",
      state: "draft",
      serial: null,
    },
  ];
  const ok = (result: unknown, meta: unknown = null) =>
    new Response(JSON.stringify({ success: true, errors: [], messages: [], meta, result }), {
      status: 200,
    });
  const fetch = async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/v1/u, "");
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({
      method: init.method ?? "GET",
      path,
      body,
      auth: new Headers(init.headers).get("authorization"),
    });
    if (path === "/domain") {
      return ok(
        [
          { id: 7, fqdn: "example.org", isDnsManaged: true },
          { id: 8, fqdn: "example.net", isDnsManaged: false },
        ],
        { pagination: { page: 1, perPage: 100, totalEntries: 2, nextPage: null, lastPage: 1 } },
      );
    }
    if (path === "/domain/7/dns/revision") return ok(revisions);
    if (path === "/domain/7/dns/revision/live/record") return ok(records);
    if (path === "/domain/7/changeset") {
      const del = (body.delete ?? []) as { name: string; type: string; rdata: string }[];
      records = records.filter(
        (r) => !del.some((d) => d.name === r.name && d.type === r.type && d.rdata === r.rdata),
      );
      for (const c of body.create ?? []) {
        records.push({ identifier: `n${records.length}`, ...c, immutable: false });
      }
      return ok({
        identifier: "live",
        createdAt: "",
        modifiedAt: "",
        state: "committed",
        serial: 3,
      });
    }
    return new Response(
      JSON.stringify({
        success: false,
        errors: [{ code: "resourceDoesNotExist", message: "nothing" }],
        meta: null,
        result: null,
      }),
      { status: 404 },
    );
  };
  return { fetch, calls };
}

describe("netcup's REST API", () => {
  it("tells keys apart and converts record data", () => {
    expect(isRestKey(KEY)).toBe(true);
    expect(isRestKey("short-legacy-key")).toBe(false);
    expect(fromRdata("MX", "10 mail.example.org.")).toEqual({
      priority: "10",
      destination: "mail.example.org.",
    });
    expect(fromRdata("SRV", "0 5 5060 sip.example.org.")).toEqual({
      priority: "0",
      destination: "5 5060 sip.example.org.",
    });
    expect(toRdata({ type: "MX", priority: "20", destination: "mx.example.org." })).toBe(
      "20 mx.example.org.",
    );
    expect(toRdata({ type: "TXT", priority: "", destination: "v=spf1 -all" })).toBe("v=spf1 -all");
  });

  it("reads the live revision with the key as bearer token", async () => {
    const { fetch, calls } = fakeRest();
    const rest = new RestClient(KEY, { fetch });
    const [zone, records] = await Promise.all([
      rest.zone("example.org"),
      rest.records("example.org"),
    ]);
    expect(zone).toMatchObject({ serial: "2", api: "rest", revision: { id: "live" } });
    expect(records.map((r) => [r.hostname, r.type, r.priority, r.destination, r.ttl])).toEqual([
      ["@", "A", "", "192.0.2.10", "300"],
      ["@", "MX", "10", "mail.example.org.", "3600"],
      ["@", "NS", "", "ns1.example.net.", "3600"],
    ]);
    expect(records[2]!.immutable).toBe(true);
    expect(calls.every((c) => c.auth === `Bearer ${KEY}`)).toBe(true);
    // Zone and records together list the revisions once.
    expect(calls.filter((c) => c.path.endsWith("/dns/revision"))).toHaveLength(1);
    await expect(rest.zone("example.net")).rejects.toThrow("CloudDNS");
  });

  it("sends changes as one committed changeset and keeps TTLs", async () => {
    const { fetch, calls } = fakeRest();
    const rest = new RestClient(KEY, { fetch });
    const before = await rest.records("example.org");
    const a = before[0]!;
    const after = await rest.update("example.org", [
      { kind: "change", before: a, after: { ...a, destination: "192.0.2.11" } },
      {
        kind: "add",
        after: { hostname: "www", type: "CNAME", priority: "", destination: "example.org." },
      },
    ]);
    const changeset = calls.find((c) => c.path === "/domain/7/changeset")!;
    expect(changeset.method).toBe("POST");
    expect(changeset.body).toEqual({
      autoCommit: true,
      strict: true,
      create: [
        { name: "@", type: "A", rdata: "192.0.2.11", ttl: 300 },
        { name: "www", type: "CNAME", rdata: "example.org.", ttl: 3600 },
      ],
      delete: [{ name: "@", type: "A", rdata: "192.0.2.10", ttl: 300 }],
    });
    expect(after.map((r) => r.destination)).toContain("192.0.2.11");
  });

  it("takes the REST API for CloudDNS domains and the CCP API for the others", async () => {
    const { fetch } = fakeRest();
    const rest = new RestClient(KEY, { fetch });
    const ccp = new CcpClient(
      { customerNumber: "10001", apiKey: "legacy", apiPassword: "pass" },
      {
        fetch: async () =>
          new Response(
            JSON.stringify({ status: "error", statuscode: 4013, shortmessage: "legacy used" }),
          ),
      },
    );
    expect((await new AccountDns(rest, ccp).zone("example.org")).api).toBe("rest");
    await expect(new AccountDns(rest, ccp).zone("example.net")).rejects.toThrow("legacy used");
    await expect(new AccountDns(rest, null).zone("example.net")).rejects.toThrow(
      "dns.error.needsLegacy",
    );
  });

  it("lists the account's domains from the REST API", async () => {
    const { fetch } = fakeRest();
    const accounts = await Accounts.open({
      env: [
        {
          id: "private",
          name: "Privat",
          customerNumber: "",
          restApiKey: KEY,
          apiKey: null,
          apiPassword: null,
          domains: ["example.com"],
          scpRefreshToken: null,
          sites: [],
          plesks: [],
        },
      ],
      demo: false,
      dataDir: null,
      fetch,
    });
    const account = accounts.get("private")!;
    expect(await accounts.domainsOf(account)).toEqual([
      "example.com",
      "example.net",
      "example.org",
    ]);
    expect(await accounts.checkKeys(account)).toMatchObject({
      rest: { domains: 2, cloudDns: 1 },
      ccp: false,
    });
  });
});

describe("paging", () => {
  it("asks for 50 per page and follows lastPage, not nextPage", async () => {
    const asked: string[] = [];
    const fetch = async (url: string) => {
      const u = new URL(url);
      asked.push(u.search);
      const page = Number(u.searchParams.get("page"));
      const perPage = Number(u.searchParams.get("perPage"));
      if (perPage > 50) {
        return new Response(
          JSON.stringify({
            success: false,
            errors: [
              { code: "validationError", message: "Entries per page may be a maximum of 50." },
            ],
          }),
          { status: 400 },
        );
      }
      const result = Array.from({ length: page < 3 ? 50 : 7 }, (_, i) => ({
        id: page * 100 + i,
        fqdn: `d${page}-${i}.example.org`,
        isDnsManaged: false,
      }));
      // As netcup does: nextPage stays 1 even on the last page.
      const meta = { pagination: { page, perPage, totalEntries: 107, nextPage: 1, lastPage: 3 } };
      return new Response(JSON.stringify({ success: true, errors: [], meta, result }));
    };
    const domains = await new RestClient(KEY, { fetch }).domains();
    expect(domains).toHaveLength(107);
    expect(asked).toEqual(["?page=1&perPage=50", "?page=2&perPage=50", "?page=3&perPage=50"]);
  });
});

describe("the key on the wire", () => {
  it("drops what copying brings along", () => {
    expect(cleanKey(` \u200b${KEY}\u00a0\r\n`)).toBe(KEY);
  });

  it("sends the key over real HTTP, also after a redirect on the same host", async () => {
    const seen: (string | undefined)[] = [];
    const server = createServer((req, res) => {
      seen.push(req.headers.authorization);
      if (req.url?.startsWith("/v1/domain?")) {
        res.writeHead(301, { location: "/v1/domain/?page=1&perPage=100" }).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ success: true, errors: [], result: [], meta: null }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    try {
      // Plain http only for this test; the guard against other hosts still holds.
      const rest = new RestClient(`${KEY}\n`, { endpoint: `http://127.0.0.1:${port}/v1` });
      await expect(rest.domains()).rejects.toThrow("redirected");
      expect(seen).toEqual([`Bearer ${KEY}`]);
    } finally {
      server.close();
    }
  });

  it("writes the header as Authorization, as netcup's API only reads it so", async () => {
    // fetch keeps the case it is given; netcup answers "token was not passed" to "authorization".
    let head = "";
    const server = createRawServer((socket) => {
      socket.once("data", (data) => {
        head = data.toString();
        const body = JSON.stringify({ success: true, errors: [], result: [], meta: null });
        socket.end(`HTTP/1.1 200 OK\r\ncontent-length: ${body.length}\r\n\r\n${body}`);
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    try {
      await new RestClient(KEY, { endpoint: `http://127.0.0.1:${port}/v1` }).domains();
      expect(head).toContain(`\r\nAuthorization: Bearer ${KEY}\r\n`);
    } finally {
      server.close();
    }
  });

  it("says which key went out when netcup does not take it", async () => {
    const fetch = async () =>
      new Response(
        JSON.stringify({
          success: false,
          errors: [
            { code: "authenticationError", message: "Authentication token was not passed." },
          ],
        }),
        { status: 400 },
      );
    await expect(new RestClient(KEY, { fetch }).domains()).rejects.toThrow(
      "64 characters, ending …kkkk",
    );
  });
});

describe("the request guard", () => {
  it("waits a minute after netcup refused, and stops itself before the limit", async () => {
    let now = 0;
    const guard = new RateGuard(() => now);
    const fetch = async () =>
      new Response(
        JSON.stringify({
          success: false,
          errors: [{ code: "validationError", message: "More than 180 requests per minute." }],
        }),
        { status: 400 },
      );
    const rest = new RestClient(KEY, { fetch, guard });
    await expect(rest.domains()).rejects.toBeInstanceOf(RateLimited);
    // No request goes out while waiting.
    const error = await rest.domains().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimited);
    expect((error as RateLimited).own).toBe(1);
    expect((error as RateLimited).seconds).toBe(60);
    now += 61_000;
    expect(guard.count()).toBe(0);

    for (let i = 0; i < 120; i++) guard.before();
    expect(() => guard.before()).toThrow(RateLimited);
  });
});
