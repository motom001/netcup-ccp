/**
 * "Websites": whether the chosen account's websites answer, and how long their certificates are
 * still valid, plus the list of websites watched.
 */
import { Button, ButtonRow, Notice, SectionTitle, Tag } from "@basis-app/ui";
import { PageHead, useWorkbench, type Texts } from "@basis-app/workbench";
import { useEffect, useState } from "react";
import type { AccountView, SiteResult, SitesAnswer } from "../../shared/types.ts";
import { api, errorText } from "../api.ts";
import { useLoad } from "../state.ts";

const date = (iso: string) => new Date(iso).toLocaleDateString();
const when = (iso: string) => {
  const at = new Date(iso);
  return at.toDateString() === new Date().toDateString()
    ? at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : at.toLocaleString([], { dateStyle: "short", timeStyle: "short" });
};

function Row({ texts, result }: { readonly texts: Texts; readonly result: SiteResult }) {
  const tls = result.tls;
  return (
    <tr>
      <td className="ccp-mono ccp-break">
        <a href={result.url} target="_blank" rel="noopener noreferrer">
          {result.url.replace(/^https:\/\//u, "").replace(/\/$/u, "")}
        </a>
      </td>
      <td>
        <Tag tone={result.tone} small dot>
          {texts.t(result.key, result.values)}
        </Tag>
      </td>
      <td>
        {result.status !== null && (
          <>
            {result.status} · {result.ms} ms
            {result.redirect && (
              <div className="ccp-muted ccp-break">
                {texts.t("sites.redirect", { to: result.redirect })}
              </div>
            )}
          </>
        )}
      </td>
      <td>
        {tls && (
          <>
            {texts.t("sites.validTo", { date: date(tls.validTo) })}
            {result.daysLeft !== null && result.daysLeft >= 0 && (
              <> · {texts.t("sites.daysLeft", { days: result.daysLeft })}</>
            )}
            {tls.issuer && <div className="ccp-muted">{tls.issuer}</div>}
          </>
        )}
      </td>
      <td className="ccp-muted" title={texts.t("sites.col.since")}>
        {when(result.since)}
      </td>
    </tr>
  );
}

function Editor({
  texts,
  base,
  answer,
  domains,
  onSaved,
}: {
  readonly texts: Texts;
  readonly base: string;
  readonly answer: SitesAnswer;
  readonly domains: readonly string[];
  readonly onSaved: (next: SitesAnswer) => void;
}) {
  const [text, setText] = useState(answer.sites.join("\n"));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "good" | "bad"; text: string } | null>(null);
  useEffect(() => setText(answer.sites.join("\n")), [answer.sites]);
  const lines = text.split(/\s+/u).filter(Boolean);
  const fromDomains = () => {
    const known = new Set(
      [...lines, ...answer.fixed].map((l) => l.replace(/^https:\/\/|\/$/gu, "")),
    );
    const more = domains.filter((d) => !known.has(d)).map((d) => `https://${d}/`);
    setText([...lines, ...more].join("\n"));
  };
  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const next = await api<SitesAnswer>(base, { method: "PUT", body: { sites: lines } });
      onSaved(next);
      setMessage({ tone: "good", text: texts.t("sites.edit.saved") });
    } catch (error) {
      setMessage({ tone: "bad", text: errorText(texts, error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="ccp-status">
      <SectionTitle>{texts.t("sites.edit.title")}</SectionTitle>
      {answer.fixed.length > 0 && (
        <p className="ccp-muted">
          {texts.t("sites.edit.fixed")} <span className="ccp-mono">{answer.fixed.join(", ")}</span>
        </p>
      )}
      <label className="ccp-field">
        <span>{texts.t("sites.edit.more")}</span>
        <textarea
          rows={6}
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
          placeholder="https://example.org/"
        />
        <small>{texts.t("sites.edit.lead")}</small>
      </label>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      <ButtonRow>
        <Button
          kind="primary"
          busy={busy}
          busyText={texts.t("sites.edit.saving")}
          onClick={() => void save()}
        >
          {texts.t("sites.edit.save")}
        </Button>
        {domains.length > 0 && (
          <Button onClick={fromDomains}>{texts.t("sites.edit.fromDomains")}</Button>
        )}
      </ButtonRow>
    </section>
  );
}

export function SitesPage({
  texts,
  account,
  domains,
}: {
  readonly texts: Texts;
  readonly account: AccountView | null;
  readonly domains: readonly string[];
}) {
  const { narrow } = useWorkbench();
  const base = account ? `/api/sites/${encodeURIComponent(account.id)}` : null;
  const loaded = useLoad(base && `sites:${base}`, () => api<SitesAnswer>(base!));
  const [fresh, setFresh] = useState<SitesAnswer | null>(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => setFresh(null), [loaded.data]);
  const answer = fresh ?? loaded.data;
  const check = async () => {
    if (!base) return;
    setChecking(true);
    try {
      setFresh(await api<SitesAnswer>(`${base}/check`, { method: "POST" }));
    } finally {
      setChecking(false);
    }
  };
  return (
    <div className="ccp-page">
      <PageHead
        texts={texts}
        narrow={narrow}
        over={account?.name}
        title={texts.t("workbench.area.sites.name")}
      >
        {texts.t("sites.lead")}
      </PageHead>
      {!account && <Notice tone="info">{texts.t("ccp.account.none")}</Notice>}
      {loaded.loading && <p className="ccp-muted">{texts.t("sites.checking")}</p>}
      {loaded.error ? <Notice tone="bad">{errorText(texts, loaded.error)}</Notice> : null}
      {answer && base && (
        <>
          <SectionTitle
            action={
              answer.results.length > 0 && (
                <Button
                  small
                  busy={checking}
                  busyText={texts.t("sites.checking")}
                  onClick={() => void check()}
                >
                  {texts.t("sites.check")}
                </Button>
              )
            }
          >
            {texts.t("sites.results")}
          </SectionTitle>
          <p className="ccp-muted">
            {answer.everyMinutes
              ? texts.t("sites.every", { minutes: answer.everyMinutes })
              : texts.t("sites.onDemand")}
          </p>
          {answer.results.length === 0 ? (
            <Notice tone="info">{texts.t("sites.none")}</Notice>
          ) : (
            <div className="ccp-table-wrap">
              <table className="ccp-table">
                <thead>
                  <tr>
                    <th>{texts.t("sites.col.site")}</th>
                    <th>{texts.t("sites.col.state")}</th>
                    <th>{texts.t("sites.col.answer")}</th>
                    <th>{texts.t("sites.col.cert")}</th>
                    <th>{texts.t("sites.col.since")}</th>
                  </tr>
                </thead>
                <tbody>
                  {answer.results.map((r) => (
                    <Row key={r.url} texts={texts} result={r} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Editor texts={texts} base={base} answer={answer} domains={domains} onSaved={setFresh} />
        </>
      )}
    </div>
  );
}
