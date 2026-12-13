/**
 * "Web hosting": the account's Plesk sign-ins (one per hosting package, web and mail apart): open,
 * or sign in with the login kept by the panel; and links to netcup's own control panels.
 */
import { Button, ButtonRow, Card, Notice, SectionTitle, Tag } from "@basis-app/ui";
import { PageHead, useWorkbench, type Texts } from "@basis-app/workbench";
import { useState } from "react";
import type { AccountView, HostingView, PleskKind, PleskView } from "../../shared/types.ts";
import { api, errorText } from "../api.ts";
import { useLoad } from "../state.ts";

const NETCUP_LINKS = [
  { key: "hosting.ccp", href: "https://www.customercontrolpanel.de/" },
  { key: "hosting.scp", href: "https://www.servercontrolpanel.de/" },
] as const;

function PleskForm({
  texts,
  plesk,
  kind,
  busy,
  onSave,
  onCancel,
  onRemove,
}: {
  readonly texts: Texts;
  readonly plesk: PleskView | null;
  readonly kind: PleskKind;
  readonly busy: boolean;
  readonly onSave: (input: Record<string, unknown>) => void;
  readonly onCancel: () => void;
  readonly onRemove?: () => void;
}) {
  const [form, setForm] = useState({
    kind: plesk?.kind ?? kind,
    name: plesk?.name ?? "",
    url: plesk?.url ?? "",
    user: plesk?.user ?? "",
    password: "",
    switchId: plesk?.switchId ?? "",
  });
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [key]: e.target.value });
  return (
    <form
      className="ccp-status"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(form);
      }}
    >
      <label className="ccp-field">
        <span>{texts.t("hosting.name")}</span>
        <input
          value={form.name}
          onChange={set("name")}
          placeholder="Webhosting 1"
          autoComplete="off"
        />
      </label>
      <label className="ccp-field">
        <span>{texts.t("hosting.kind")}</span>
        <select value={form.kind} onChange={set("kind")}>
          <option value="web">{texts.t("hosting.kind.web")}</option>
          <option value="mail">{texts.t("hosting.kind.mail")}</option>
        </select>
      </label>
      <label className="ccp-field">
        <span>{texts.t("hosting.url")}</span>
        <input
          value={form.url}
          onChange={set("url")}
          placeholder="https://host.example.net:8443"
          spellCheck={false}
          autoComplete="off"
        />
        <small>{texts.t("hosting.url.hint")}</small>
      </label>
      <label className="ccp-field">
        <span>{texts.t("hosting.user")}</span>
        <input value={form.user} onChange={set("user")} spellCheck={false} autoComplete="off" />
      </label>
      <label className="ccp-field">
        <span>{texts.t("hosting.password")}</span>
        <input
          type="password"
          value={form.password}
          onChange={set("password")}
          placeholder={plesk?.password ? texts.t("hosting.password.kept") : ""}
          autoComplete="new-password"
        />
        <small>{texts.t("hosting.password.hint")}</small>
      </label>
      <details className="ccp-more">
        <summary>{texts.t("hosting.switchId")}</summary>
        <label className="ccp-field">
          <input value={form.switchId} onChange={set("switchId")} inputMode="numeric" />
          <small>{texts.t("hosting.switchId.hint")}</small>
        </label>
      </details>
      <ButtonRow>
        <Button kind="primary" type="submit" busy={busy}>
          {texts.t("hosting.save")}
        </Button>
        <Button onClick={onCancel}>{texts.t("hosting.cancel")}</Button>
        {plesk?.password && (
          <Button onClick={() => onSave({ ...form, forgetPassword: true })}>
            {texts.t("hosting.password.forget")}
          </Button>
        )}
        {onRemove && (
          <Button kind="danger" onClick={onRemove}>
            {texts.t("hosting.remove")}
          </Button>
        )}
      </ButtonRow>
    </form>
  );
}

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
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<"save" | "login" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const path = `${base}/${encodeURIComponent(plesk.id)}`;

  const run = async (what: "save", call: () => Promise<HostingView>) => {
    setBusy(what);
    setError(null);
    try {
      onChanged(await call());
      setEditing(false);
    } catch (e) {
      setError(errorText(texts, e));
    } finally {
      setBusy(null);
    }
  };

  const signIn = async () => {
    // The window opens right away, or the browser blocks it as a pop-up.
    const tab = window.open("", "_blank");
    setBusy("login");
    setError(null);
    try {
      const { path: page } = await api<{ path: string }>(`${path}/login`, {
        method: "POST",
        body: {},
      });
      if (tab) {
        tab.opener = null;
        tab.location.href = page;
      } else {
        location.assign(page);
      }
    } catch (e) {
      tab?.close();
      setError(errorText(texts, e));
    } finally {
      setBusy(null);
    }
  };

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
        {plesk.name}
      </SectionTitle>
      {editing ? (
        <PleskForm
          texts={texts}
          plesk={plesk}
          kind={plesk.kind}
          busy={busy === "save"}
          onSave={(input) =>
            void run("save", () => api<HostingView>(path, { method: "PUT", body: input }))
          }
          onCancel={() => setEditing(false)}
          onRemove={() => void run("save", () => api<HostingView>(path, { method: "DELETE" }))}
        />
      ) : (
        <>
          <p className="ccp-mono ccp-break">{plesk.url}</p>
          <p className="ccp-muted">
            {plesk.user && plesk.password
              ? texts.t("hosting.login.kept", { user: plesk.user })
              : texts.t("hosting.login.none")}
          </p>
          <ButtonRow>
            {plesk.user && plesk.password && (
              <Button
                kind="primary"
                busy={busy === "login"}
                busyText={texts.t("hosting.signingIn")}
                onClick={() => void signIn()}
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
  const [fresh, setFresh] = useState<{ from: unknown; view: HostingView } | null>(null);
  const [adding, setAdding] = useState<PleskKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const view = fresh && fresh.from === loaded.data ? fresh.view : loaded.data;
  const changed = (next: HostingView) => setFresh({ from: loaded.data, view: next });

  const add = async (input: Record<string, unknown>) => {
    if (!base) return;
    setBusy(true);
    setError(null);
    try {
      changed(await api<HostingView>(base, { method: "POST", body: input }));
      setAdding(null);
    } catch (e) {
      setError(errorText(texts, e));
    } finally {
      setBusy(false);
    }
  };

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
      {view &&
        base &&
        (["web", "mail"] as const).map((kind) => {
          const list = view.plesks.filter((p) => p.kind === kind);
          return (
            <section key={kind} className="ccp-status">
              <SectionTitle
                action={
                  adding === null && (
                    <Button kind="create" small onClick={() => setAdding(kind)}>
                      {texts.t("hosting.add")}
                    </Button>
                  )
                }
              >
                {texts.t(`hosting.kind.${kind}`)}
              </SectionTitle>
              {list.length === 0 && adding !== kind && (
                <p className="ccp-muted">{texts.t("hosting.notSet")}</p>
              )}
              <div className="ccp-cards">
                {list.map((p) => (
                  <PleskCard key={p.id} texts={texts} base={base} plesk={p} onChanged={changed} />
                ))}
                {adding === kind && (
                  <Card>
                    <SectionTitle>{texts.t("hosting.add")}</SectionTitle>
                    <PleskForm
                      texts={texts}
                      plesk={null}
                      kind={kind}
                      busy={busy}
                      onSave={(input) => void add(input)}
                      onCancel={() => setAdding(null)}
                    />
                    {error && <Notice tone="bad">{error}</Notice>}
                  </Card>
                )}
              </div>
            </section>
          );
        })}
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
