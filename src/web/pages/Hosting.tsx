/**
 * "Web hosting": the account's Plesk for web and mail (open, or sign in with the login kept by the
 * panel), and links to netcup's own control panels.
 */
import { Button, ButtonRow, Card, Notice, SectionTitle, Tag } from "@basis-app/ui";
import { PageHead, useWorkbench, type Texts } from "@basis-app/workbench";
import { useEffect, useState } from "react";
import type { AccountView, HostingView, PleskView } from "../../shared/types.ts";
import { api, errorText } from "../api.ts";
import { useLoad } from "../state.ts";

const NETCUP_LINKS = [
  { key: "hosting.ccp", href: "https://www.customercontrolpanel.de/" },
  { key: "hosting.scp", href: "https://www.servercontrolpanel.de/" },
] as const;

const packagesText = (plesk: PleskView) =>
  plesk.packages.map((p) => `${p.name}=${p.id}`).join("\n");

/** Lines "Name=ID"; the server says when one is not valid. */
const parsePackages = (text: string) =>
  text
    .split(/\n+/u)
    .filter((l) => l.trim() !== "")
    .map((l) => {
      const at = l.lastIndexOf("=");
      return at < 0 ? { name: l, id: "" } : { name: l.slice(0, at), id: l.slice(at + 1) };
    });

function PleskCard({
  texts,
  base,
  plesk,
  onChanged,
}: {
  readonly texts: Texts;
  readonly base: string;
  readonly plesk: PleskView;
  readonly onChanged: (next: HostingView) => void;
}) {
  const [editing, setEditing] = useState(plesk.url === null && !plesk.fixed);
  const [url, setUrl] = useState(plesk.url ?? "");
  const [user, setUser] = useState(plesk.user ?? "");
  const [password, setPassword] = useState("");
  const [packages, setPackages] = useState(packagesText(plesk));
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setUrl(plesk.url ?? "");
    setUser(plesk.user ?? "");
    setPackages(packagesText(plesk));
  }, [plesk]);

  const save = async (forgetPassword = false) => {
    setBusy("save");
    setError(null);
    try {
      onChanged(
        await api<HostingView>(`${base}/${plesk.kind}`, {
          method: "PUT",
          body: { url, user, password, forgetPassword, packages: parsePackages(packages) },
        }),
      );
      setPassword("");
      setEditing(false);
    } catch (e) {
      setError(errorText(texts, e));
    } finally {
      setBusy(null);
    }
  };

  const signIn = async (pkg: string | null) => {
    // The window opens right away, or the browser blocks it as a pop-up.
    const tab = window.open("", "_blank");
    setBusy(pkg ?? "login");
    setError(null);
    try {
      const { path } = await api<{ path: string }>(`${base}/${plesk.kind}/login`, {
        method: "POST",
        body: { package: pkg },
      });
      if (tab) {
        tab.opener = null;
        tab.location.href = path;
      } else {
        location.assign(path);
      }
    } catch (e) {
      tab?.close();
      setError(errorText(texts, e));
    } finally {
      setBusy(null);
    }
  };

  const title = texts.t(`hosting.plesk.${plesk.kind}`);
  const canSignIn = plesk.user !== null && plesk.password;
  return (
    <Card>
      <SectionTitle
        action={
          plesk.fixed ? (
            <Tag tone="muted" small>
              {texts.t("hosting.fixed")}
            </Tag>
          ) : !editing ? (
            <Button kind="link" small onClick={() => setEditing(true)}>
              {texts.t("hosting.edit")}
            </Button>
          ) : null
        }
      >
        {title}
      </SectionTitle>
      {plesk.url && !editing && (
        <>
          <p className="ccp-mono ccp-break">{plesk.url}</p>
          <p className="ccp-muted">
            {plesk.user && plesk.password
              ? texts.t("hosting.login.kept", { user: plesk.user })
              : texts.t("hosting.login.none")}
          </p>
          {canSignIn && plesk.packages.length > 0 && (
            <ul className="ccp-packages">
              {plesk.packages.map((p) => (
                <li key={p.id}>
                  <span>
                    {p.name}{" "}
                    <span className="ccp-muted">
                      · {texts.t("hosting.package.id", { id: p.id })}
                    </span>
                  </span>
                  <Button
                    kind="primary"
                    small
                    busy={busy === p.id}
                    busyText={texts.t("hosting.signingIn")}
                    onClick={() => void signIn(p.id)}
                  >
                    {texts.t("hosting.signIn")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <ButtonRow>
            {canSignIn && plesk.packages.length === 0 && (
              <Button
                kind="primary"
                busy={busy === "login"}
                busyText={texts.t("hosting.signingIn")}
                onClick={() => void signIn(null)}
              >
                {texts.t("hosting.signIn")}
              </Button>
            )}
            <a
              className="ccp-button-link"
              href={plesk.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {texts.t("hosting.open")} ↗
            </a>
          </ButtonRow>
        </>
      )}
      {!plesk.url && !editing && <p className="ccp-muted">{texts.t("hosting.notSet")}</p>}
      {editing && (
        <form
          className="ccp-status"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="ccp-field">
            <span>{texts.t("hosting.url")}</span>
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://host.example.net:8443"
              spellCheck={false}
              autoComplete="off"
            />
            <small>{texts.t("hosting.url.hint")}</small>
          </label>
          <label className="ccp-field">
            <span>{texts.t("hosting.user")}</span>
            <input
              value={user}
              onChange={(e) => setUser(e.target.value)}
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          <label className="ccp-field">
            <span>{texts.t("hosting.password")}</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={plesk.password ? texts.t("hosting.password.kept") : ""}
              autoComplete="new-password"
            />
            <small>{texts.t("hosting.password.hint")}</small>
          </label>
          <label className="ccp-field">
            <span>{texts.t("hosting.packages")}</span>
            <textarea
              rows={3}
              value={packages}
              onChange={(e) => setPackages(e.target.value)}
              placeholder={"Webhosting 1=12345\nWebhosting 2=12346"}
              spellCheck={false}
            />
            <small>{texts.t("hosting.packages.hint")}</small>
          </label>
          <ButtonRow>
            <Button kind="primary" type="submit" busy={busy === "save"}>
              {texts.t("hosting.save")}
            </Button>
            {plesk.url && (
              <Button onClick={() => setEditing(false)}>{texts.t("hosting.cancel")}</Button>
            )}
            {plesk.password && (
              <Button kind="danger" onClick={() => void save(true)}>
                {texts.t("hosting.password.forget")}
              </Button>
            )}
          </ButtonRow>
        </form>
      )}
      {error && <Notice tone="bad">{error}</Notice>}
    </Card>
  );
}

export function HostingPage({
  texts,
  account,
}: {
  readonly texts: Texts;
  readonly account: AccountView | null;
}) {
  const { narrow } = useWorkbench();
  const base = account ? `/api/hosting/${encodeURIComponent(account.id)}` : null;
  const loaded = useLoad(base && `hosting:${base}`, () => api<HostingView>(base!));
  const [fresh, setFresh] = useState<HostingView | null>(null);
  useEffect(() => setFresh(null), [loaded.data]);
  const view = fresh ?? loaded.data;
  return (
    <div className="ccp-page">
      <PageHead
        texts={texts}
        narrow={narrow}
        over={account?.name}
        title={texts.t("workbench.area.hosting.name")}
      >
        {texts.t("hosting.lead")}
      </PageHead>
      {!account && <Notice tone="info">{texts.t("ccp.account.none")}</Notice>}
      {loaded.error ? <Notice tone="bad">{errorText(texts, loaded.error)}</Notice> : null}
      {view && base && (
        <div className="ccp-cards">
          {view.plesks.map((p) => (
            <PleskCard key={p.kind} texts={texts} base={base} plesk={p} onChanged={setFresh} />
          ))}
        </div>
      )}
      <SectionTitle>{texts.t("hosting.netcup")}</SectionTitle>
      <ul className="ccp-links">
        {NETCUP_LINKS.map((l) => (
          <li key={l.key}>
            <a href={l.href} target="_blank" rel="noopener noreferrer">
              {texts.t(l.key)} ↗
            </a>
          </li>
        ))}
      </ul>
      <p className="ccp-muted">{texts.t("hosting.sso")}</p>
    </div>
  );
}
