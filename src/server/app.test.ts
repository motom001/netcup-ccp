import { Accounts } from "./accounts.ts";
import { createApp } from "./app.ts";
import { readConfig } from "./config.ts";
import { SignIn } from "./signin.ts";

async function app(env: Record<string, string>) {
  const config = readConfig(env);
  const accounts = await Accounts.open({ env: config.accounts, demo: config.demo, dataDir: null });
  return createApp({
    config,
    accounts,
    signIn: new SignIn(config.adminPassword, Date.now, config.readToken),
    version: "0.0.0",
  });
}

const get = (path: string, headers: Record<string, string> = {}) =>
  new Request(`http://panel.test${path}`, { headers });
const send = (path: string, method: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://panel.test${path}`, {
    method,
    headers: { "content-type": "application/json", host: "panel.test", ...headers },
    body: JSON.stringify(body),
  });

describe("the panel's API", () => {
  it("serves demo zones without sign-in when no password is set", async () => {
    const handle = await app({ NETCUP_DEMO: "true" });
    const domains = await (await handle(get("/api/dns/demo-private"))).json();
    expect(domains).toEqual({ domains: ["example.net", "example.org"] });
    const zone = await (await handle(get("/api/dns/demo-private/example.org"))).json();
    expect(zone.zone.dnssec).toBe(true);
    expect(zone.records.length).toBeGreaterThan(3);
    expect((await handle(get("/api/dns/demo-private/example.com"))).status).toBe(404);
  });

  it("checks the mail records of a demo domain", async () => {
    const handle = await app({ NETCUP_DEMO: "true" });
    const mail = await (await handle(get("/api/dns/demo-private/example.org/mail"))).json();
    expect(mail.resolver).toBe("8.8.8.8");
    const tones = Object.fromEntries(
      mail.findings.map((f: { check: string; tone: string }) => [f.check, f.tone]),
    );
    expect(tones).toEqual({ mx: "good", spf: "good", dkim: "good", dmarc: "good", dnssec: "good" });
  });

  it("watches the demo websites and warns on the overview", async () => {
    const handle = await app({ NETCUP_DEMO: "true" });
    const sites = await (await handle(get("/api/sites/demo-family"))).json();
    expect(sites.everyMinutes).toBe(15);
    expect(sites.results.map((r: { url: string; tone: string }) => [r.url, r.tone])).toEqual([
      ["https://example.com/", "good"],
      ["https://shop.example.com/", "bad"],
    ]);
    const changed = await (
      await handle(
        send("/api/sites/demo-private", "PUT", { sites: ["example.net", "example.org"] }),
      )
    ).json();
    expect(changed.sites).toEqual(["https://example.net/"]);
    expect(changed.results).toHaveLength(3);
    expect(
      (await handle(send("/api/sites/demo-private", "PUT", { sites: ["ftp://x"] }))).status,
    ).toBe(400);
    await handle(get("/api/sites/demo-private"));
    const overview = await (await handle(get("/api/workbench/overview"))).json();
    const keys = JSON.stringify(overview);
    expect(keys).toContain("sites.notice.bad");
    expect(keys).toContain("sites.notice.expiring");
  });

  it("signs in to a demo Plesk through a one-time page", async () => {
    const handle = await app({ NETCUP_DEMO: "true" });
    const view = await (await handle(get("/api/hosting/demo-private"))).json();
    expect(view.plesks.map((p: { id: string; kind: string }) => [p.id, p.kind])).toEqual([
      ["demo-web-1", "web"],
      ["demo-web-2", "web"],
      ["demo-mail-1", "mail"],
    ]);
    expect(JSON.stringify(view)).not.toContain('"password":"');
    const login = (id: string) => handle(send(`/api/hosting/demo-private/${id}/login`, "POST", {}));
    const { path } = await (await login("demo-web-2")).json();
    const page = await handle(get(path));
    expect(await page.text()).toContain("https://web2.example.net:8443/login_up.php");
    expect((await handle(get(path))).status).toBe(410);
    expect((await login("demo-mail-1")).status).toBe(400);
    expect((await login("made-up")).status).toBe(404);
    expect(
      (
        await handle(
          send("/api/hosting/demo-private/demo-web-1", "PUT", {
            kind: "web",
            name: "x",
            url: "web.example.net",
          }),
        )
      ).status,
    ).toBe(400);
  });

  it("adds, changes and removes Plesk sign-ins", async () => {
    const handle = await app({ NETCUP_DEMO: "true" });
    const base = "/api/hosting/demo-family";
    const added = await (
      await handle(
        send(base, "POST", {
          kind: "mail",
          name: "Mail",
          url: "mail.example.com:8443",
          user: "postmaster",
          password: "secret",
        }),
      )
    ).json();
    const mail = added.plesks[0];
    expect(mail).toMatchObject({
      kind: "mail",
      name: "Mail",
      url: "https://mail.example.com:8443/",
      user: "postmaster",
      password: true,
      switchId: null,
      fixed: false,
    });
    const changed = await (
      await handle(
        send(`${base}/${mail.id}`, "PUT", {
          kind: "mail",
          name: "Mail 2",
          url: "mail2.example.com",
          user: "postmaster",
          switchId: "7",
        }),
      )
    ).json();
    expect(changed.plesks[0]).toMatchObject({ name: "Mail 2", password: true, switchId: "7" });
    const { path } = await (await handle(send(`${base}/${mail.id}/login`, "POST", {}))).json();
    expect(await (await handle(get(path))).text()).toContain("/smb/account/switch/id/7");
    expect(
      (await handle(send(base, "POST", { kind: "web", name: "W", url: "http://x.example.com" })))
        .status,
    ).toBe(400);
    const removed = await (await handle(send(`${base}/${mail.id}`, "DELETE", {}))).json();
    expect(removed.plesks).toEqual([]);
  });

  it("keeps Plesk sign-ins from the environment fixed", async () => {
    const handle = await app({
      NETCUP_API_KEY: "k".repeat(64),
      NETCUP_WEB_PLESK_URL: "web1.example.org:8443",
      NETCUP_WEB_PLESK_USER: "web1",
      NETCUP_WEB_PLESK_PASSWORD: "pw",
      NETCUP_WEB_PLESK_2_URL: "web2.example.org:8443",
      NETCUP_WEB_PLESK_2_NAME: "Shop",
    });
    const view = await (await handle(get("/api/hosting/default"))).json();
    expect(view.plesks).toMatchObject([
      { id: "env-web-1", name: "Web-Plesk", url: "https://web1.example.org:8443/", fixed: true },
      { id: "env-web-2", name: "Shop", url: "https://web2.example.org:8443/", fixed: true },
    ]);
    expect(
      (
        await handle(
          send("/api/hosting/default/env-web-1", "PUT", {
            kind: "web",
            name: "x",
            url: "other.example.org",
          }),
        )
      ).status,
    ).toBe(400);
  });

  it("asks for the admin password when one is set", async () => {
    const handle = await app({ NETCUP_DEMO: "true", ADMIN_PASSWORD: "correct horse" });
    expect((await handle(get("/api/netcup-accounts"))).status).toBe(401);
    expect((await handle(get("/api/workbench/frame"))).status).toBe(401);
    expect((await handle(send("/api/session", "POST", { password: "wrong" }))).status).toBe(401);

    const signedIn = await handle(send("/api/session", "POST", { password: "correct horse" }));
    expect(signedIn.status).toBe(200);
    const cookie = signedIn.headers.get("set-cookie")!;
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    const session = cookie.split(";")[0]!;
    const list = await handle(get("/api/netcup-accounts", { cookie: session }));
    expect(list.status).toBe(200);
    expect(await list.json()).toHaveLength(2);
  });

  it("refuses changes from another site", async () => {
    const handle = await app({});
    const answer = await handle(
      send("/api/netcup-accounts", "POST", {}, { origin: "https://evil.example" }),
    );
    expect(answer.status).toBe(403);
  });

  it("creates an account and shows it masked", async () => {
    const handle = await app({});
    const created = await handle(
      send("/api/netcup-accounts", "POST", {
        name: "Privat",
        customerNumber: "12345",
        apiKey: "abcd-efgh-9876",
        apiPassword: "secret",
        domains: ["example.org"],
      }),
    );
    expect(created.status).toBe(201);
    const view = await created.json();
    expect(view.apiKey).toBe("••••9876");
    expect(JSON.stringify(view)).not.toContain("secret");
  });

  it("says servers are not connected yet for real accounts", async () => {
    const handle = await app({
      NETCUP_CUSTOMER_NUMBER: "1",
      NETCUP_API_KEY: "k",
      NETCUP_API_PASSWORD: "p",
    });
    expect(await (await handle(get("/api/servers/default"))).json()).toEqual({
      connected: false,
      servers: [],
    });
  });

  it("changes demo records only after a preview, and notices changes in between", async () => {
    const handle = await app({ NETCUP_DEMO: "true" });
    const path = "/api/dns/demo-family/example.com";
    const zone = await (await handle(get(path))).json();
    const wanted = [
      ...zone.records.filter((r: { type: string }) => r.type !== "TXT"),
      { hostname: "shop", type: "A", priority: "", destination: "198.51.100.41" },
    ];

    const preview = await (
      await handle(send(`${path}/preview`, "POST", { records: wanted }))
    ).json();
    expect(preview.changes.map((c: { kind: string }) => c.kind)).toEqual(["add", "delete"]);
    expect(preview.problems).toEqual([]);
    // Nothing changed yet.
    expect((await (await handle(get(path))).json()).records).toHaveLength(zone.records.length);

    const applied = await handle(
      send(`${path}/apply`, "POST", { records: wanted, basis: preview.basis }),
    );
    expect(applied.status).toBe(200);
    const after = await applied.json();
    expect(after.records.map((r: { hostname: string }) => r.hostname)).toContain("shop");
    expect(Number(after.zone.serial)).toBe(Number(zone.zone.serial) + 1);

    // The same preview again: the zone has changed since.
    const stale = await handle(
      send(`${path}/apply`, "POST", { records: wanted, basis: preview.basis }),
    );
    expect(stale.status).toBe(409);
  });

  it("follows a demo change from netcup to the public resolvers", async () => {
    let now = 1_800_000_000_000;
    const clock = () => now;
    const config = readConfig({ NETCUP_DEMO: "true" });
    const accounts = await Accounts.open({ env: [], demo: true, dataDir: null, clock });
    const handle = createApp({ config, accounts, signIn: new SignIn(null), version: "0", clock });
    const path = "/api/dns/demo-family/example.com";
    const zone = await (await handle(get(path))).json();
    const before = await (await handle(get(`${path}/status`))).json();
    expect(before.changedAt).toBeNull();
    expect(before.nameservers).toHaveLength(3);
    expect(before.sets.every((s: { stage: string }) => s.stage === "global")).toBe(true);

    const wanted = [
      ...zone.records,
      { hostname: "shop", type: "A", priority: "", destination: "198.51.100.41" },
    ];
    const preview = await (
      await handle(send(`${path}/preview`, "POST", { records: wanted }))
    ).json();
    await handle(send(`${path}/apply`, "POST", { records: wanted, basis: preview.basis }));

    const stageOfShop = async () => {
      const status = await (await handle(get(`${path}/status`))).json();
      expect(status.sets[0].hostname).toBe("shop");
      expect(status.sets[0].changed).toBe(true);
      return status.sets[0].stage;
    };
    expect(await stageOfShop()).toBe("saved");
    now += 11_000;
    expect(await stageOfShop()).toBe("nameservers");
    now += 60_000;
    expect(await stageOfShop()).toBe("global");
  });

  it("starts and stops demo servers through a task", async () => {
    let now = 1_800_000_000_000;
    const clock = () => now;
    const config = readConfig({ NETCUP_DEMO: "true" });
    const accounts = await Accounts.open({ env: [], demo: true, dataDir: null, clock });
    const handle = createApp({ config, accounts, signIn: new SignIn(null), version: "0", clock });
    const list = async () =>
      (await (await handle(get("/api/servers/demo-private"))).json()).servers;
    const test = (await list()).find((s: { nickname: string }) => s.nickname === "Testserver");
    expect(test.state).toBe("stopped");

    const bad = await handle(
      send(`/api/servers/demo-private/${test.id}/action`, "POST", { action: "explode" }),
    );
    expect(bad.status).toBe(400);
    const started = await (
      await handle(send(`/api/servers/demo-private/${test.id}/action`, "POST", { action: "start" }))
    ).json();
    expect(started.task.done).toBe(false);
    const task = () => handle(get(`/api/servers/demo-private/tasks/${started.task.uuid}`));
    expect((await (await task()).json()).done).toBe(false);
    now += 5_000;
    expect((await (await task()).json()).state).toBe("FINISHED");
    expect((await list()).find((s: { id: string }) => s.id === test.id).state).toBe("running");
  });

  it("refuses invalid records on apply", async () => {
    const handle = await app({ NETCUP_DEMO: "true" });
    const path = "/api/dns/demo-family/example.com";
    const bad = [{ hostname: "@", type: "A", priority: "", destination: "not an address" }];
    const preview = await (await handle(send(`${path}/preview`, "POST", { records: bad }))).json();
    expect(preview.problems).toEqual([{ index: 0, key: "dns.error.ipv4" }]);
    const applied = await handle(
      send(`${path}/apply`, "POST", { records: bad, basis: preview.basis }),
    );
    expect(applied.status).toBe(400);
    expect((await applied.json()).error).toBe("dns.error.invalid");
  });

  it("shows a red notice when DATA_DIR cannot be used", async () => {
    const config = readConfig({ DATA_DIR: "/data" });
    const accounts = await Accounts.open({ env: [], demo: false, dataDir: null });
    const handle = createApp({
      config,
      accounts,
      signIn: new SignIn(null),
      version: "0.0.0",
      storageProblem: { dir: "/data", code: "EACCES", user: "1000:1000", owner: "1026:100" },
    });
    const overview = await (await handle(get("/api/workbench/overview"))).json();
    const notice = overview.notices.find((n: { key: string }) => n.key === "container.data-dir");
    expect(notice).toMatchObject({ level: "bad", text: { key: "ccp.notice.dataDir.owner" } });
    expect(notice.text.values).toMatchObject({ puid: "1026", pgid: "100" });
    const container = await (await handle(get("/api/container"))).json();
    expect(container.dataDir).toBeNull();
    expect(container.dataDirProblem.code).toBe("EACCES");
  });

  it("lets the read token read, and nothing else", async () => {
    const token = "made-up-read-token-0123456789";
    const handle = await app({ NETCUP_DEMO: "true", ADMIN_PASSWORD: "pw", READ_TOKEN: token });
    const bearer = { authorization: `Bearer ${token}` };
    expect((await handle(get("/api/dns/demo-private"))).status).toBe(401);
    const accounts = await (await handle(get("/api/netcup-accounts", bearer))).json();
    expect(accounts.map((a: { id: string }) => a.id)).toContain("demo-private");
    expect((await handle(get("/api/dns/demo-private/example.org", bearer))).status).toBe(200);
    expect((await handle(get("/api/dns/demo-private/example.org/status", bearer))).status).toBe(
      200,
    );
    expect((await handle(get("/api/servers/demo-private", bearer))).status).toBe(200);
    expect((await handle(get("/api/container", bearer))).status).toBe(200);
    // Not what the token names: Plesk logins, the SCP sign-in, the Workbench, any change.
    expect((await handle(get("/api/hosting/demo-private", bearer))).status).toBe(403);
    expect((await handle(get("/api/netcup-accounts/demo-private/scp", bearer))).status).toBe(403);
    expect((await handle(get("/api/workbench/overview", bearer))).status).toBe(403);
    const write = send("/api/sites/demo-private", "PUT", { sites: [] }, bearer);
    expect((await handle(write)).status).toBe(403);
    const wrong = { authorization: "Bearer made-up-wrong-token-0123456789" };
    expect((await handle(get("/api/dns/demo-private", wrong))).status).toBe(401);
  });

  it("refuses bearer tokens when no read token is set, even without a password", async () => {
    const handle = await app({ NETCUP_DEMO: "true" });
    const bearer = { authorization: "Bearer made-up-read-token-0123456789" };
    expect((await handle(get("/api/dns/demo-private", bearer))).status).toBe(401);
    expect((await handle(get("/api/dns/demo-private"))).status).toBe(200);
  });

  it("does not take a short read token", () => {
    const config = readConfig({ READ_TOKEN: "short" });
    expect(config.readToken).toBeNull();
    expect(config.problems.join(" ")).toContain("READ_TOKEN");
  });
});
