import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Accounts, viewOf } from "./accounts.ts";

const env = [
  {
    id: "private",
    name: "Privat",
    customerNumber: "12345",
    restApiKey: null,
    apiKey: "abcdefgh1234",
    apiPassword: "pw",
    domains: ["example.org"],
    scpRefreshToken: null,
    sites: [],
    plesks: [],
  },
];

describe("Accounts", () => {
  it("never shows a secret to the browser", async () => {
    const accounts = await Accounts.open({ env, demo: false, dataDir: null });
    const view = viewOf(accounts.get("private")!);
    expect(view.apiKey).toBe("••••1234");
    expect(JSON.stringify(view)).not.toContain("abcdefgh");
    expect(JSON.stringify(view)).not.toContain('"pw"');
  });

  it("keeps accounts set up in the panel in DATA_DIR, readable only by the owner", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ccp-"));
    const accounts = await Accounts.open({ env, demo: false, dataDir: dir });
    const created = await accounts.create({
      name: "Familie",
      customerNumber: "67890",
      apiKey: "k",
      apiPassword: "p",
      domains: ["Example.NET.", "example.net"],
    });
    expect(created.domains).toEqual(["example.net"]);
    expect((await stat(join(dir, "accounts.json"))).mode & 0o777).toBe(0o600);

    const again = await Accounts.open({ env, demo: false, dataDir: dir });
    expect(again.list().map((a) => a.name)).toEqual(["Privat", "Familie"]);
    const raw = JSON.parse(await readFile(join(dir, "accounts.json"), "utf8"));
    expect(raw.accounts[0].customerNumber).toBe("67890");
  });

  it("keeps the stored key when the form leaves it empty", async () => {
    const accounts = await Accounts.open({ env: [], demo: false, dataDir: null });
    const a = await accounts.create({
      name: "A",
      customerNumber: "1",
      apiKey: "key1",
      apiPassword: "p1",
      domains: [],
    });
    const b = await accounts.update(a.id, { name: "B", customerNumber: "2", domains: [] });
    expect([b.name, b.apiKey, b.apiPassword]).toEqual(["B", "key1", "p1"]);
  });

  it("adds domains to accounts from the environment, nothing else", async () => {
    const accounts = await Accounts.open({ env, demo: false, dataDir: null });
    const changed = await accounts.update("private", {
      name: "Other",
      customerNumber: "999",
      domains: ["example.org", "example.com"],
    });
    expect([changed.name, changed.customerNumber]).toEqual(["Privat", "12345"]);
    expect(changed.fixedDomains).toEqual(["example.org"]);
    expect(changed.domains).toEqual(["example.com"]);
    await expect(accounts.remove("private")).rejects.toThrow("error.readOnly");
  });

  it("refuses what is not valid", async () => {
    const accounts = await Accounts.open({ env: [], demo: false, dataDir: null });
    const base = { name: "A", customerNumber: "1", apiKey: "k", apiPassword: "p", domains: [] };
    await expect(accounts.create({ ...base, customerNumber: "K-1" })).rejects.toThrow(
      "error.customerNumber",
    );
    await expect(accounts.create({ ...base, domains: ["not a domain"] })).rejects.toThrow(
      "error.domain",
    );
    await expect(accounts.create({ ...base, apiKey: "" })).rejects.toThrow("error.legacyKeys");
    await expect(accounts.create({ ...base, apiKey: "", apiPassword: "" })).rejects.toThrow(
      "error.keys",
    );
    await expect(accounts.create({ ...base, customerNumber: "" })).rejects.toThrow(
      "error.customerNumber",
    );
    await expect(accounts.create({ ...base, name: " " })).rejects.toThrow("error.name");
  });

  it("brings made-up accounts in demo mode", async () => {
    const accounts = await Accounts.open({ env: [], demo: true, dataDir: null });
    expect(accounts.list().map((a) => a.source)).toEqual(["demo", "demo"]);
  });

  it("reads Plesk sign-ins kept before several were possible", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ccp-"));
    await writeFile(
      join(dir, "accounts.json"),
      JSON.stringify({
        version: 1,
        accounts: [],
        extraDomains: {},
        plesk: {
          private: { web: { url: "https://web.example.org/", user: "u", password: "p" } },
        },
      }),
    );
    const accounts = await Accounts.open({ env, demo: false, dataDir: dir });
    expect(accounts.get("private")!.plesks).toEqual([
      {
        id: "web",
        name: "Web-Plesk",
        kind: "web",
        url: "https://web.example.org/",
        user: "u",
        password: "p",
        switchId: null,
        fixed: false,
      },
    ]);
  });
});
