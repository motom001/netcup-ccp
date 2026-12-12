/**
 * "netcup customer accounts": every account the panel knows, from the environment, set up here or
 * made up (demo). Keys set here never come back to the browser; the form only replaces them.
 */
import {
  Button,
  ButtonRow,
  ColumnHead,
  EntryList,
  Facts,
  ListEntry,
  Notice,
  SAVE_BAR_TEXTS_DE,
  SAVE_BAR_TEXTS_EN,
  SaveBar,
  SectionTitle,
  Tag,
  useDraft,
} from "@basis-app/ui";
import { PageHead, useWorkbench, type Texts } from "@basis-app/workbench";
import { useState } from "react";
import type { AccountInput, AccountView, ContainerView, KeyCheckView } from "../../shared/types.ts";
import { api, errorText } from "../api.ts";
import { navigate, useLoad, type Loaded } from "../state.ts";
import { ScpConnect } from "./ScpConnect.tsx";

const sourceTone = { env: "info", stored: "good", demo: "muted" } as const;

export function SourceTag({
  texts,
  account,
}: {
  readonly texts: Texts;
  readonly account: AccountView;
}) {
  return (
    <Tag tone={sourceTone[account.source]} small>
      {texts.t(`ccp.source.${account.source}`)}
    </Tag>
  );
}

export function AccountsList({
  texts,
  accounts,
  chosen,
}: {
  readonly texts: Texts;
  readonly accounts: Loaded<AccountView[]>;
  readonly chosen: string | undefined;
}) {
  return (
    <>
      <ColumnHead title={texts.t("ccp.accounts.title")} />
      <ButtonRow>
        <Button kind="create" small onClick={() => navigate("/workbench/netcup-accounts/new")}>
          {texts.t("ccp.accounts.new")}
        </Button>
      </ButtonRow>
      {accounts.error ? <Notice tone="bad">{errorText(texts, accounts.error)}</Notice> : null}
      {accounts.data?.length === 0 && <Notice tone="info">{texts.t("ccp.accounts.empty")}</Notice>}
      <EntryList label={texts.t("ccp.accounts.title")}>
        {accounts.data?.map((a) => (
          <ListEntry
            key={a.id}
            title={a.name}
            {...(a.customerNumber ? { id: a.customerNumber } : {})}
            tag={<SourceTag texts={texts} account={a} />}
            sub={texts.t("ccp.accounts.domains", {
              count: a.fixedDomains.length + a.domains.length,
            })}
            href={`/workbench/netcup-accounts/${encodeURIComponent(a.id)}`}
            current={a.id === chosen}
          />
        ))}
      </EntryList>
    </>
  );
}

interface Form {
  name: string;
  customerNumber: string;
  restApiKey: string;
  apiKey: string;
  apiPassword: string;
  domains: string;
}

const formOf = (a: AccountView | null): Form => ({
  name: a?.name ?? "",
  customerNumber: a?.customerNumber ?? "",
  restApiKey: "",
  apiKey: "",
  apiPassword: "",
  domains: (a?.domains ?? []).join("\n"),
});

interface PageProps {
  readonly texts: Texts;
  /** `null` = a new account. */
  readonly account: AccountView | null;
  readonly onChanged: (open?: string) => Promise<void>;
}

export function AccountPage({
  loading,
  id,
  ...props
}: Omit<PageProps, "account"> & {
  readonly account: AccountView | null;
  readonly loading: boolean;
  readonly id: string;
}) {
  if (loading) return <p className="ccp-muted">{props.texts.t("ccp.loading")}</p>;
  if (id !== "new" && !props.account) {
    return <Notice tone="bad">{props.texts.t("error.notFound")}</Notice>;
  }
  return <AccountForm {...props} />;
}

function AccountForm({ texts, account, onChanged }: PageProps) {
  const { narrow } = useWorkbench();
  const container = useLoad("container", () => api<ContainerView>("/api/container"));
  const saved = formOf(account);
  const [form, setForm] = useState<Form>(saved);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<{ tone: "good" | "bad"; text: string } | undefined>();
  const isNew = account === null;
  const draft = useDraft(saved, form, {
    isNew,
    reset: () => setForm(saved),
    close: () => navigate("/workbench/netcup-accounts"),
    texts: texts.language.startsWith("de") ? SAVE_BAR_TEXTS_DE : SAVE_BAR_TEXTS_EN,
  });

  const env = account?.source === "env";
  const demo = account?.source === "demo";
  const set = (part: keyof Form) => (e: { target: { value: string } }) => {
    setMessage(undefined);
    setForm({ ...form, [part]: e.target.value });
  };

  const save = async () => {
    setBusy(true);
    setMessage(undefined);
    const input: AccountInput = {
      name: form.name,
      customerNumber: form.customerNumber,
      domains: form.domains.split(/[\s,;]+/u).filter(Boolean),
      ...(form.restApiKey ? { restApiKey: form.restApiKey } : {}),
      ...(form.apiKey ? { apiKey: form.apiKey } : {}),
      ...(form.apiPassword ? { apiPassword: form.apiPassword } : {}),
    };
    try {
      if (isNew) {
        const created = await api<AccountView>("/api/netcup-accounts", {
          method: "POST",
          body: input,
        });
        await onChanged(`/workbench/netcup-accounts/${encodeURIComponent(created.id)}`);
      } else {
        await api(`/api/netcup-accounts/${encodeURIComponent(account.id)}`, {
          method: "PUT",
          body: input,
        });
        await onChanged();
        setMessage({ tone: "good", text: texts.t("ccp.account.saved") });
      }
    } catch (e) {
      setMessage({ tone: "bad", text: errorText(texts, e) });
    } finally {
      setBusy(false);
    }
  };

  const check = async () => {
    if (!account) return;
    setChecking(true);
    setMessage(undefined);
    try {
      const found = await api<KeyCheckView>(
        `/api/netcup-accounts/${encodeURIComponent(account.id)}/check`,
        { method: "POST" },
      );
      const parts = [
        found.rest ? texts.t("ccp.account.check.rest", found.rest) : null,
        found.ccp ? texts.t("ccp.account.check.ccp") : null,
        texts.t("ccp.account.check.requests", { count: found.requests }),
      ];
      setMessage({ tone: "good", text: parts.filter(Boolean).join(" ") });
    } catch (e) {
      setMessage({ tone: "bad", text: errorText(texts, e) });
    } finally {
      setChecking(false);
    }
  };

  const remove = async () => {
    if (!account || !confirm(texts.t("ccp.account.delete.ask", { name: account.name }))) return;
    try {
      await api(`/api/netcup-accounts/${encodeURIComponent(account.id)}`, { method: "DELETE" });
      await onChanged("/workbench/netcup-accounts");
    } catch (e) {
      setMessage({ tone: "bad", text: errorText(texts, e) });
    }
  };

  const status = (value: boolean) => (
    <Tag tone={value ? "good" : "warn"} small dot>
      {texts.t(value ? "ccp.account.set" : "ccp.account.missing")}
    </Tag>
  );

  return (
    <form
      className="ccp-page"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={draft.onKeyDown}
    >
      <PageHead
        texts={texts}
        narrow={narrow}
        over={texts.t("workbench.area.netcup-accounts.short")}
        title={isNew ? texts.t("ccp.accounts.new") : account.name}
      />
      {account && (
        <Facts
          framed
          rows={[
            {
              label: texts.t("ccp.account.source"),
              value: <SourceTag texts={texts} account={account} />,
            },
            {
              label: texts.t("ccp.account.restApiKey"),
              value: account.restApiKey ? <code>{account.restApiKey}</code> : status(false),
            },
            {
              label: texts.t("ccp.account.legacy"),
              value: account.apiKey ? (
                <>
                  <code>{account.apiKey}</code> · {account.customerNumber}
                </>
              ) : (
                <Tag tone="muted" small>
                  {texts.t("ccp.account.legacy.none")}
                </Tag>
              ),
            },
            {
              label: texts.t("ccp.account.scp"),
              value: (
                <Tag tone={account.scp ? "good" : "muted"} small dot>
                  {texts.t(account.scp ? "ccp.account.scp.set" : "ccp.account.scp.missing")}
                </Tag>
              ),
            },
          ]}
        />
      )}
      {env && <Notice tone="info">{texts.t("ccp.account.fromEnv")}</Notice>}
      {demo && <Notice tone="info">{texts.t("ccp.account.demo")}</Notice>}
      {container.data && container.data.dataDir === null && !demo && (
        <Notice tone="warn">{texts.t("ccp.account.ephemeral")}</Notice>
      )}

      {!env && !demo && (
        <>
          <SectionTitle>{texts.t("ccp.account.item")}</SectionTitle>
          <label className="ccp-field">
            <span>{texts.t("ccp.account.name")}</span>
            <input value={form.name} onChange={set("name")} maxLength={80} required />
            <small>{texts.t("ccp.account.name.hint")}</small>
          </label>
          <label className="ccp-field">
            <span>{texts.t("ccp.account.restApiKey")}</span>
            <input
              type="password"
              value={form.restApiKey}
              onChange={set("restApiKey")}
              autoComplete="off"
              placeholder={account?.restApiKey ?? ""}
            />
            <small>{texts.t("ccp.account.restApiKey.hint")}</small>
          </label>
          <SectionTitle>{texts.t("ccp.account.legacy")}</SectionTitle>
          <p className="ccp-muted">{texts.t("ccp.account.legacy.lead")}</p>
          <label className="ccp-field">
            <span>{texts.t("ccp.account.customerNumber")}</span>
            <input
              value={form.customerNumber}
              onChange={set("customerNumber")}
              inputMode="numeric"
              pattern="\d{1,12}"
              autoComplete="off"
            />
          </label>
          <label className="ccp-field">
            <span>{texts.t("ccp.account.apiKey")}</span>
            <input
              type="password"
              value={form.apiKey}
              onChange={set("apiKey")}
              autoComplete="off"
              placeholder={account?.apiKey ?? ""}
            />
          </label>
          <label className="ccp-field">
            <span>{texts.t("ccp.account.apiPassword")}</span>
            <input
              type="password"
              value={form.apiPassword}
              onChange={set("apiPassword")}
              autoComplete="new-password"
              placeholder={account?.apiPassword ? "••••••••" : ""}
            />
            <small>{texts.t(isNew ? "ccp.account.keys.hintNew" : "ccp.account.keys.hint")}</small>
          </label>
        </>
      )}

      {account && !demo && (
        <ScpConnect texts={texts} account={account} onChanged={() => onChanged()} />
      )}

      {env && account.fixedDomains.length > 0 && (
        <>
          <SectionTitle>{texts.t("ccp.account.fixedDomains")}</SectionTitle>
          <p className="ccp-mono">{account.fixedDomains.join(", ")}</p>
        </>
      )}
      {!demo && (
        <label className="ccp-field">
          <span>{texts.t("ccp.account.domains")}</span>
          <textarea rows={5} value={form.domains} onChange={set("domains")} spellCheck={false} />
          <small>{texts.t("ccp.account.domains.hint")}</small>
        </label>
      )}

      {!demo && (
        <SaveBar
          draft={draft}
          item={texts.t("ccp.account.item")}
          texts={texts.language.startsWith("de") ? SAVE_BAR_TEXTS_DE : SAVE_BAR_TEXTS_EN}
          busy={busy}
          {...(message ? { message } : {})}
          {...(account?.source === "stored"
            ? {
                remove: (
                  <Button kind="danger" small onClick={() => void remove()}>
                    {texts.t("ccp.account.delete")}
                  </Button>
                ),
              }
            : {})}
          {...(account && (account.apiKey || account.restApiKey)
            ? {
                extra: (
                  <Button
                    kind="secondary"
                    busy={checking}
                    busyText={texts.t("ccp.account.checking")}
                    onClick={() => void check()}
                  >
                    {texts.t("ccp.account.check")}
                  </Button>
                ),
              }
            : {})}
        />
      )}
    </form>
  );
}
