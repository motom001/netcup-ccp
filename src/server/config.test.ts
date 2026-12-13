import { readConfig, secret } from "./config.ts";

describe("readConfig", () => {
  it("reads the websites to watch and how often", () => {
    const config = readConfig({
      NETCUP_API_KEY: "k".repeat(64),
      NETCUP_SITES: "example.org, http://www.example.net/shop ftp://example.com",
      SITE_CHECK_MINUTES: "0",
    });
    expect(config.accounts[0]!.sites).toEqual([
      "https://example.org/",
      "http://www.example.net/shop",
    ]);
    expect(config.problems).toEqual([
      'NETCUP_SITES: "ftp://example.com" is not a website address.',
    ]);
    expect(config.siteCheckMinutes).toBeNull();
    expect(readConfig({}).siteCheckMinutes).toBe(15);
    expect(readConfig({ SITE_CHECK_MINUTES: "x" }).problems).toHaveLength(1);
  });

  it("reads one account from the short names", () => {
    const config = readConfig({
      NETCUP_CUSTOMER_NUMBER: "12345",
      NETCUP_API_KEY: "key",
      NETCUP_API_PASSWORD: "pass",
      NETCUP_DOMAINS: "Example.org, example.net",
    });
    expect(config.accounts).toEqual([
      {
        id: "default",
        name: "default",
        customerNumber: "12345",
        restApiKey: null,
        apiKey: "key",
        apiPassword: "pass",
        domains: ["example.org", "example.net"],
        scpRefreshToken: null,
        sites: [],
        plesks: [],
      },
    ]);
    expect(config.problems).toEqual([]);
    expect(config.dataDir).toBeNull();
    expect(config.adminPassword).toBeNull();
  });

  it("reads several accounts by id and names what is missing", () => {
    const config = readConfig({
      NETCUP_ACCOUNTS: "private, family,Bad_Id",
      NETCUP_PRIVATE_NAME: "Privat",
      NETCUP_PRIVATE_CUSTOMER_NUMBER: "1",
      NETCUP_PRIVATE_API_KEY: "k",
      NETCUP_PRIVATE_API_PASSWORD: "p",
      NETCUP_FAMILY_API_KEY: "k2",
    });
    expect(config.accounts.map((a) => [a.id, a.name, a.restApiKey])).toEqual([
      ["private", "Privat", null],
      ["family", "family", "k2"],
    ]);
    expect(config.problems).toHaveLength(1);
  });

  it("tells the REST key from the legacy keys", () => {
    const rest = "r".repeat(64);
    const only = readConfig({ NETCUP_API_KEY: rest }).accounts[0]!;
    expect([only.restApiKey, only.apiKey, only.customerNumber]).toEqual([rest, null, ""]);

    const both = readConfig({
      NETCUP_API_KEY: rest,
      NETCUP_CUSTOMER_NUMBER: "10001",
      NETCUP_LEGACY_API_KEY: "legacy",
      NETCUP_API_PASSWORD: "pass",
    });
    expect(both.accounts[0]).toMatchObject({ restApiKey: rest, apiKey: "legacy" });
    expect(both.problems).toEqual([]);

    const legacyWithoutNumber = readConfig({
      NETCUP_LEGACY_API_KEY: "legacy",
      NETCUP_API_PASSWORD: "pass",
    });
    expect(legacyWithoutNumber.problems).toHaveLength(1);
  });

  it("takes secrets from files", () => {
    const files: Record<string, string> = { "/run/secrets/key": "from-file\n" };
    expect(secret({ X_FILE: "/run/secrets/key" }, "X", (p) => files[p]!)).toBe("from-file");
    expect(secret({ X: "direct", X_FILE: "/nope" }, "X")).toBe("direct");
    expect(secret({}, "X")).toBeNull();
  });

  it("knows demo, port and data folder", () => {
    const config = readConfig({ NETCUP_DEMO: "true", PORT: "9000", DATA_DIR: "/data" });
    expect(config.demo).toBe(true);
    expect(config.port).toBe(9000);
    expect(config.dataDir).toBe("/data");
  });

  it("reads the resolvers for the DNS status", () => {
    expect(readConfig({}).resolvers).toBeNull();
    const config = readConfig({ DNS_RESOLVERS: "Home=192.0.2.1, 2001:db8::53, bad=nope" });
    expect(config.resolvers).toEqual([
      { name: "Home", address: "192.0.2.1" },
      { name: "2001:db8::53", address: "2001:db8::53" },
    ]);
    expect(config.problems).toHaveLength(1);
  });
});
