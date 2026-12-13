import { PleskLogins, afterLogin, loginAction, parsePackages, pleskUrl } from "./hosting.ts";

const TEXTS = { title: "Plesk", button: "On" };

describe("Plesk addresses", () => {
  it("keeps only the https origin", () => {
    expect(pleskUrl("host.example.net:8443")).toBe("https://host.example.net:8443/");
    expect(pleskUrl("https://host.example.net:8443/login_up.php?x=1")).toBe(
      "https://host.example.net:8443/",
    );
    expect(pleskUrl("http://host.example.net")).toBeNull();
    expect(pleskUrl("https://u:p@host.example.net")).toBeNull();
    expect(pleskUrl("localhost")).toBeNull();
    expect(loginAction("https://host.example.net:8443/")).toBe(
      "https://host.example.net:8443/login_up.php",
    );
  });
});

describe("Plesk sign-in pages", () => {
  it("serves a page once, escaped, that may post only to the Plesk", async () => {
    const logins = new PleskLogins();
    const token = logins.issue("https://host.example.net:8443/", "web<1>", 'pa"ss&');
    const page = logins.page(token, TEXTS)!;
    const html = await page.text();
    expect(html).toContain('action="https://host.example.net:8443/login_up.php"');
    expect(html).toContain('name="login_name" value="web&#60;1&#62;"');
    expect(html).toContain('name="passwd" value="pa&#34;ss&#38;"');
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("content-security-policy")).toContain(
      "form-action https://host.example.net:8443",
    );
    expect(logins.page(token, TEXTS)).toBeNull();
    expect(logins.page("made-up", TEXTS)).toBeNull();
  });

  it("forgets a page after a minute", () => {
    let now = 0;
    const logins = new PleskLogins(() => now);
    const token = logins.issue("https://host.example.net/", "u", "p");
    now += 61_000;
    expect(logins.page(token, TEXTS)).toBeNull();
  });
});

describe("Plesk packages", () => {
  it("takes names with numeric subscription ids", () => {
    expect(
      parsePackages([
        { name: " Web 1 ", id: "12" },
        { name: "Web 2", id: 13 },
      ]),
    ).toEqual([
      { name: "Web 1", id: "12" },
      { name: "Web 2", id: "13" },
    ]);
    expect(parsePackages([{ name: "Web", id: "12/../x" }])).toBeNull();
    expect(parsePackages([{ name: "", id: "1" }])).toBeNull();
  });

  it("jumps into the package after the login", async () => {
    expect(afterLogin("web", "12")).toBe("/smb/account/switch/id/12?returnUrl=%2Fsmb%2Fweb%2Fview");
    expect(afterLogin("web", null)).toBeNull();
    const logins = new PleskLogins();
    const token = logins.issue("https://host.example.net/", "u", "p", afterLogin("web", "12"));
    expect(await logins.page(token, TEXTS)!.text()).toContain(
      'name="success_redirect_url" value="/smb/account/switch/id/12?returnUrl=%2Fsmb%2Fweb%2Fview"',
    );
  });
});
