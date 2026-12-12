import { CcpClient, CcpError, type Fetch } from "./ccp.ts";

const ok = (responsedata: unknown) =>
  new Response(JSON.stringify({ status: "success", statuscode: 2000, responsedata }));
const error = (statuscode: number, longmessage: string) =>
  new Response(
    JSON.stringify({
      status: "error",
      statuscode,
      shortmessage: "Error",
      longmessage,
      responsedata: "",
    }),
  );

function fakeNetcup(
  answers: Array<(body: { action: string; param: Record<string, unknown> }) => Response>,
) {
  const calls: Array<{ action: string; param: Record<string, unknown> }> = [];
  const fetch: Fetch = async (_url, init) => {
    const body = JSON.parse(String(init.body)) as {
      action: string;
      param: Record<string, unknown>;
    };
    calls.push(body);
    const next = answers.shift();
    if (!next) throw new Error(`unexpected call ${body.action}`);
    return next(body);
  };
  return { fetch, calls };
}

const credentials = { customerNumber: "12345", apiKey: "key", apiPassword: "secret" };

describe("CcpClient", () => {
  it("signs in once and reuses the session", async () => {
    const { fetch, calls } = fakeNetcup([
      () => ok({ apisessionid: "s1" }),
      () =>
        ok({
          dnsrecords: [
            {
              id: 1,
              hostname: "@",
              type: "A",
              priority: "0",
              destination: "192.0.2.1",
              state: "yes",
            },
          ],
        }),
      () =>
        ok({
          name: "example.org",
          ttl: "86400",
          serial: "1",
          refresh: "1",
          retry: "1",
          expire: "1",
          dnssecstatus: true,
        }),
    ]);
    const client = new CcpClient(credentials, { fetch });
    expect(await client.records("example.org")).toEqual([
      { id: "1", hostname: "@", type: "A", priority: "0", destination: "192.0.2.1", state: "yes" },
    ]);
    expect((await client.zone("example.org")).dnssec).toBe(true);
    expect(calls.map((c) => c.action)).toEqual(["login", "infoDnsRecords", "infoDnsZone"]);
    expect(calls[0]!.param).toEqual({
      customernumber: "12345",
      apikey: "key",
      apipassword: "secret",
    });
    expect(calls[1]!.param).toMatchObject({ apisessionid: "s1", domainname: "example.org" });
    expect(calls[1]!.param).not.toHaveProperty("apipassword");
  });

  it("signs in again when netcup forgot the session", async () => {
    const { fetch, calls } = fakeNetcup([
      () => ok({ apisessionid: "s1" }),
      () => error(4001, "The session id is not in a valid format."),
      () => ok({ apisessionid: "s2" }),
      () => ok({ dnsrecords: [] }),
    ]);
    const client = new CcpClient(credentials, { fetch });
    expect(await client.records("example.org")).toEqual([]);
    expect(calls.map((c) => c.action)).toEqual([
      "login",
      "infoDnsRecords",
      "login",
      "infoDnsRecords",
    ]);
    expect(calls[3]!.param.apisessionid).toBe("s2");
  });

  it("renews the session before netcup's 15 minutes run out", async () => {
    let now = 0;
    const { fetch, calls } = fakeNetcup([
      () => ok({ apisessionid: "s1" }),
      () => ok({ dnsrecords: [] }),
      () => ok({ apisessionid: "s2" }),
      () => ok({ dnsrecords: [] }),
    ]);
    const client = new CcpClient(credentials, { fetch, clock: () => now });
    await client.records("example.org");
    now += 13 * 60 * 1000;
    await client.records("example.org");
    expect(calls.map((c) => c.action)).toEqual([
      "login",
      "infoDnsRecords",
      "login",
      "infoDnsRecords",
    ]);
  });

  it("passes netcup's message on wrong keys", async () => {
    const { fetch } = fakeNetcup([() => error(4013, "Validation Error.")]);
    const client = new CcpClient(credentials, { fetch });
    await expect(client.check()).rejects.toThrow(CcpError);
  });

  it("sends changes as one record set with ids and delete marks", async () => {
    const { fetch, calls } = fakeNetcup([
      () => ok({ apisessionid: "s1" }),
      () => ok({ dnsrecords: [] }),
    ]);
    const client = new CcpClient(credentials, { fetch });
    const before = {
      id: "7",
      hostname: "old",
      type: "A",
      priority: "0",
      destination: "192.0.2.7",
      state: "yes",
    };
    await client.update("example.org", [
      {
        kind: "add",
        after: { hostname: "new", type: "A", priority: "", destination: "192.0.2.8" },
      },
      {
        kind: "change",
        before,
        after: { hostname: "old", type: "A", priority: "", destination: "192.0.2.9" },
      },
      { kind: "delete", before },
    ]);
    expect(calls[1]!.action).toBe("updateDnsRecords");
    expect(calls[1]!.param.dnsrecordset).toEqual({
      dnsrecords: [
        { hostname: "new", type: "A", priority: "", destination: "192.0.2.8", deleterecord: false },
        {
          id: "7",
          hostname: "old",
          type: "A",
          priority: "",
          destination: "192.0.2.9",
          deleterecord: false,
        },
        {
          id: "7",
          hostname: "old",
          type: "A",
          priority: "0",
          destination: "192.0.2.7",
          deleterecord: true,
        },
      ],
    });
  });
});
