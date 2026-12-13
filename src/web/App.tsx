/**
 * The panel in the browser: sign-in when an admin password is set, then the bar with the account
 * switcher above the Workbench of @basis-app. Every area works on the customer account chosen at
 * the top (like the house switcher of DomusVox).
 */
import { Button, Notice } from "@basis-app/ui";
import {
  Overview,
  Workbench,
  createAreaList,
  fetchFrame,
  overviewApi,
  parseLocation,
  useFrame,
  useNarrow,
  useOverview,
  type AreaContent,
  type Texts,
} from "@basis-app/workbench";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { AREAS, GROUPS } from "../shared/areas.ts";
import type { AccountView, ServersAnswer, SessionView } from "../shared/types.ts";
import { api, errorText } from "./api.ts";
import { AccountsList, AccountPage } from "./pages/Accounts.tsx";
import { ContainerPage } from "./pages/Container.tsx";
import { DomainList, ZonePage } from "./pages/Dns.tsx";
import { ServerList, ServerPage } from "./pages/Servers.tsx";
import { SitesPage } from "./pages/Sites.tsx";
import { ChecksList, MailCheckPage } from "./pages/MailCheck.tsx";
import { HostingPage } from "./pages/Hosting.tsx";
import { navigate, useAddress, useChosenAccount, useLoad } from "./state.ts";

export function App({ texts }: { readonly texts: Texts }) {
  const session = useLoad("session", () => api<SessionView>("/api/session"));
  if (session.loading) return <p className="ccp-loading">{texts.t("ccp.loading")}</p>;
  if (session.error || !session.data) {
    return (
      <div className="ccp-center">
        <Notice tone="bad">{errorText(texts, session.error)}</Notice>
        <Button onClick={() => void session.reload()}>{texts.t("ccp.retry")}</Button>
      </div>
    );
  }
  if (!session.data.signedIn) return <Login texts={texts} onDone={session.reload} />;
  return <Shell texts={texts} loginRequired={session.data.loginRequired} />;
}

function Login({ texts, onDone }: { readonly texts: Texts; readonly onDone: () => Promise<void> }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/session", { method: "POST", body: { password } });
      await onDone();
    } catch (e) {
      setError(errorText(texts, e));
      setBusy(false);
    }
  };
  return (
    <main className="ccp-center">
      <form className="ccp-login" onSubmit={(e) => void submit(e)}>
        <h1>{texts.t("ccp.brand")}</h1>
        <p className="ccp-muted">{texts.t("ccp.login.lead")}</p>
        <label className="ccp-field">
          <span>{texts.t("ccp.login.password")}</span>
          <input
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && <Notice tone="bad">{error}</Notice>}
        <Button kind="primary" type="submit" busy={busy}>
          {texts.t("ccp.login.submit")}
        </Button>
      </form>
    </main>
  );
}

function Shell({
  texts,
  loginRequired,
}: {
  readonly texts: Texts;
  readonly loginRequired: boolean;
}) {
  const areas = useMemo(() => createAreaList({ groups: [...GROUPS], areas: [...AREAS] }), []);
  const address = useAddress();
  const where = parseLocation(areas, address.pathname, address.search);
  useEffect(() => {
    if (where.redirect) navigate(where.redirect, true);
  }, [where.redirect]);
  const narrow = useNarrow();
  const frame = useFrame(useMemo(() => fetchFrame(), []));
  const overview = useOverview(
    useMemo(() => overviewApi(), []),
    where.area === "overview",
  );

  const accounts = useLoad("accounts", () => api<AccountView[]>("/api/netcup-accounts"));
  const ids = accounts.data?.map((a) => a.id);
  const { account, choose } = useChosenAccount(ids);
  const current = accounts.data?.find((a) => a.id === account) ?? null;

  const domains = useLoad(account && `dns:${account}`, () =>
    api<{ domains: string[] }>(`/api/dns/${encodeURIComponent(account!)}`),
  );
  const servers = useLoad(account && `servers:${account}`, () =>
    api<ServersAnswer>(`/api/servers/${encodeURIComponent(account!)}`),
  );

  // Counts of the chosen account beside DNS and Servers (the server cannot know the choice).
  const { setCount } = frame;
  useEffect(() => {
    if (frame.loading) return;
    setCount("dns", domains.data?.domains.length ?? null);
    setCount("servers", servers.data?.connected ? servers.data.servers.length : null);
    setCount("netcup-accounts", accounts.data?.length ?? null);
  }, [frame.loading, domains.data, servers.data, accounts.data, setCount]);

  const accountsChanged = async (open?: string) => {
    await accounts.reload();
    await Promise.all([domains.reload(), servers.reload(), overview.reload()]);
    if (open !== undefined) navigate(open);
  };

  const content = (area: string, id: string | undefined): AreaContent | null => {
    switch (area) {
      case "overview":
        return { list: <Overview state={overview} texts={texts} narrow={narrow} /> };
      case "dns":
        return {
          list: <DomainList texts={texts} account={current} domains={domains} chosen={id} />,
          ...(id && current
            ? { page: <ZonePage texts={texts} account={current} domain={id} /> }
            : {}),
        };
      case "servers":
        return {
          list: <ServerList texts={texts} account={current} answer={servers} chosen={id} />,
          ...(id && servers.data && current
            ? {
                page: (
                  <ServerPage
                    texts={texts}
                    account={current}
                    server={servers.data.servers.find((s) => s.id === id)}
                    onChanged={servers.reload}
                  />
                ),
              }
            : {}),
        };
      case "checks":
        return {
          list: <ChecksList texts={texts} account={current} domains={domains} chosen={id} />,
          ...(id === "websites"
            ? {
                page: (
                  <SitesPage
                    key={account ?? ""}
                    texts={texts}
                    account={current}
                    domains={domains.data?.domains ?? []}
                  />
                ),
              }
            : id && current
              ? { page: <MailCheckPage texts={texts} account={current} domain={id} /> }
              : {}),
        };
      case "hosting":
        return { page: <HostingPage key={account ?? ""} texts={texts} account={current} /> };
      case "netcup-accounts":
        return {
          list: <AccountsList texts={texts} accounts={accounts} chosen={id} />,
          ...(id
            ? {
                page: (
                  <AccountPage
                    key={id}
                    id={id}
                    texts={texts}
                    account={
                      id === "new" ? null : (accounts.data?.find((a) => a.id === id) ?? null)
                    }
                    loading={accounts.loading}
                    onChanged={accountsChanged}
                  />
                ),
              }
            : {}),
        };
      case "container":
        return { page: <ContainerPage texts={texts} /> };
      default:
        return null;
    }
  };

  const signOut = async () => {
    await api("/api/session", { method: "DELETE" });
    location.assign("/workbench");
  };

  return (
    <div className="ccp-shell">
      <header className="ccp-bar">
        <a className="ccp-bar__brand" href="/workbench">
          {texts.t("ccp.brand")}
        </a>
        <div className="ccp-bar__account">
          {accounts.data && accounts.data.length > 0 ? (
            <label>
              <span className="ccp-bar__label">{texts.t("ccp.account")}</span>
              <select value={account ?? ""} onChange={(e) => choose(e.target.value)}>
                {accounts.data.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.customerNumber ? `${a.name} · ${a.customerNumber}` : a.name}
                  </option>
                ))}
              </select>
            </label>
          ) : accounts.data ? (
            <a href="/workbench/netcup-accounts/new">{texts.t("ccp.account.add")}</a>
          ) : null}
        </div>
        {loginRequired && (
          <Button kind="link" small onClick={() => void signOut()}>
            {texts.t("ccp.signOut")}
          </Button>
        )}
      </header>
      <div className="ccp-main">
        <Workbench
          areas={areas}
          texts={texts}
          location={where}
          frame={frame}
          notices={overview.notices}
          content={content}
          storagePrefix="netcup-ccp"
        />
      </div>
    </div>
  );
}
