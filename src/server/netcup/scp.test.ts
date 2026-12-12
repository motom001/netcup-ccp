import { Accounts } from "../accounts.ts";
import { ScpClient, ScpDeviceFlow, serverView } from "./scp.ts";

type Call = { url: string; method: string; body: string; headers: Headers };

/** A made-up SCP and Keycloak; refresh tokens rotate on every use. */
function fakeScp(options: { pending?: number } = {}) {
  const calls: Call[] = [];
  let pending = options.pending ?? 1;
  let refresh = "refresh-1";
  let access = 0;
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  const fetch = async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    calls.push({ url, method: init.method ?? "GET", body: String(init.body ?? ""), headers });
    const path = new URL(url).pathname;
    const form = new URLSearchParams(String(init.body ?? ""));
    if (path.endsWith("/auth/device")) {
      return json({
        device_code: "dev-1",
        user_code: "ABCD-EFGH",
        verification_uri: "https://scp.example.net/device",
        verification_uri_complete: "https://scp.example.net/device?user_code=ABCD-EFGH",
        expires_in: 600,
        interval: 5,
      });
    }
    if (path.endsWith("/token")) {
      if (form.get("grant_type")?.endsWith("device_code")) {
        if (pending-- > 0) return json({ error: "authorization_pending" }, 400);
        return json({ access_token: "a0", refresh_token: refresh, expires_in: 300 });
      }
      if (form.get("refresh_token") !== refresh) return json({ error: "invalid_grant" }, 400);
      refresh = `refresh-${Number(refresh.split("-")[1]) + 1}`;
      access++;
      return json({ access_token: `a${access}`, refresh_token: refresh, expires_in: 300 });
    }
    if (path.endsWith("/revoke")) return new Response(null, { status: 200 });
    const auth = headers.get("authorization");
    if (auth !== `Bearer a${access}`) return json({ message: "expired" }, 401);
    if (path === "/scp-core/api/v1/servers" && init.method === "GET") {
      return json([{ id: 7, name: "v1000000007" }]);
    }
    if (path === "/scp-core/api/v1/servers/7" && (init.method ?? "GET") === "GET") {
      return json({
        id: 7,
        name: "v1000000007",
        nickname: "Web",
        hostname: "web.example.org",
        template: { id: 1, name: "VPS 1000" },
        site: { id: 1, city: "Nürnberg" },
        ipv4Addresses: [{ id: 1, ip: "192.0.2.7" }],
        ipv6Addresses: [{ id: 2, networkPrefix: "2001:db8:7::", networkPrefixLength: 64 }],
        maxCpuCount: 8,
        serverLiveInfo: {
          state: "RUNNING",
          uptimeInSeconds: 3600,
          cpuCount: 4,
          maxServerMemoryInMiB: 8192,
          disks: [{ capacityInMiB: 262144 }],
          interfaces: [{ trafficThrottled: false }],
        },
      });
    }
    if (path === "/scp-core/api/v1/servers/7" && init.method === "PATCH") {
      return json({ uuid: "0f0e0d0c-1111-4222-8333-444455556666", state: "RUNNING" }, 202);
    }
    if (path.startsWith("/scp-core/api/v1/tasks/")) {
      return json({ uuid: path.split("/").pop(), state: "FINISHED" });
    }
    return json({ message: "not found" }, 404);
  };
  return { fetch, calls, current: () => refresh };
}

describe("netcup's Server Control Panel", () => {
  it("signs in with a device code", async () => {
    const { fetch, calls } = fakeScp();
    const flow = new ScpDeviceFlow({ fetch });
    const start = await flow.start();
    expect(start).toMatchObject({ userCode: "ABCD-EFGH", interval: 5 });
    expect(new URLSearchParams(calls[0]!.body).get("scope")).toBe("offline_access openid");
    expect(await flow.poll(start.deviceCode)).toEqual({ state: "pending" });
    expect(await flow.poll(start.deviceCode)).toEqual({
      state: "connected",
      refreshToken: "refresh-1",
    });
  });

  it("keeps the newest refresh token and lists servers with their live state", async () => {
    const { fetch } = fakeScp();
    const kept: string[] = [];
    const client = new ScpClient("refresh-1", { fetch, onToken: (t) => kept.push(t) });
    const servers = await client.servers();
    expect(kept).toEqual(["refresh-2"]);
    expect(servers).toEqual([
      {
        id: "7",
        name: "v1000000007",
        nickname: "Web",
        hostname: "web.example.org",
        state: "running",
        stateRaw: "RUNNING",
        product: "VPS 1000",
        location: "Nürnberg",
        ipv4: ["192.0.2.7"],
        ipv6: ["2001:db8:7::/64"],
        cores: 4,
        memoryGiB: 8,
        diskGiB: 256,
        uptimeSeconds: 3600,
        rescue: false,
        disabled: false,
        throttled: false,
      },
    ]);
    // A second refresh uses the rotated token.
    await client.accessToken(true);
    expect(kept).toEqual(["refresh-2", "refresh-3"]);
  });

  it("changes the state with a merge patch and follows the task", async () => {
    const { fetch, calls } = fakeScp();
    const client = new ScpClient("refresh-1", { fetch });
    const task = await client.act("7", "poweroff");
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.url).toMatch(/\/servers\/7\?stateOption=POWEROFF$/u);
    expect(patch.headers.get("content-type")).toBe("application/merge-patch+json");
    expect(JSON.parse(patch.body)).toEqual({ state: "OFF" });
    expect(task?.done).toBe(false);
    expect(await client.task(task!.uuid)).toMatchObject({ done: true, failed: false });
    await expect(client.act("7; drop", "start")).rejects.toThrow("no such server");
  });

  it("says when the sign-in is no longer valid", async () => {
    const { fetch } = fakeScp();
    const client = new ScpClient("refresh-old", { fetch });
    await expect(client.servers()).rejects.toMatchObject({ key: "scp.error.expired" });
  });

  it("maps states it does not know to unknown", () => {
    expect(serverView({ id: 1, serverLiveInfo: { state: "PAUSED" } })).toMatchObject({
      state: "unknown",
      stateRaw: "PAUSED",
    });
  });
});

describe("SCP sign-in of an account", () => {
  it("connects through the device flow, keeps the token, and disconnects", async () => {
    const { fetch, calls } = fakeScp({ pending: 0 });
    let now = 0;
    const accounts = await Accounts.open({
      env: [],
      demo: false,
      dataDir: null,
      fetch,
      clock: () => now,
    });
    const created = await accounts.create({
      name: "Privat",
      customerNumber: "",
      restApiKey: "k".repeat(64),
      domains: [],
    });
    const waiting = await accounts.scpConnect(created);
    expect(waiting).toMatchObject({ state: "waiting", userCode: "ABCD-EFGH" });
    // Not before the interval netcup asked for.
    expect((await accounts.scpConnectState(accounts.get(created.id)!)).state).toBe("waiting");
    now += 5_000;
    expect((await accounts.scpConnectState(accounts.get(created.id)!)).state).toBe("connected");
    const account = accounts.get(created.id)!;
    expect(account.scpRefreshToken).toBe("refresh-1");
    expect((await accounts.servers(account)).servers).toHaveLength(1);
    // The rotated token is kept.
    expect(accounts.get(created.id)!.scpRefreshToken).toBe("refresh-2");

    await accounts.scpDisconnect(accounts.get(created.id)!);
    expect(accounts.get(created.id)!.scpRefreshToken).toBeNull();
    expect(calls.some((c) => c.url.endsWith("/revoke"))).toBe(true);
    expect((await accounts.servers(accounts.get(created.id)!)).connected).toBe(false);
  });
});
