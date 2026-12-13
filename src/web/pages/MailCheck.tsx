/**
 * "Mail check": MX, SPF, DKIM, DMARC and DNSSEC of a domain as a public resolver answers them, each
 * with a verdict. Asked when the page opens and on demand.
 */
import { Button, Notice, SectionTitle, Tag, type Tone } from "@basis-app/ui";
import { ColumnHead, EntryList, ListEntry } from "@basis-app/ui";
import { PageHead, useWorkbench, type Texts } from "@basis-app/workbench";
import { useState } from "react";
import type { AccountView, MailCheck as MailCheckAnswer, MailFinding } from "../../shared/types.ts";
import { api, errorText } from "../api.ts";
import { useLoad, type Loaded } from "../state.ts";

function Finding({ texts, finding }: { readonly texts: Texts; readonly finding: MailFinding }) {
  return (
    <tr>
      <td>{texts.t(`mail.label.${finding.check}`)}</td>
      <td>
        <Tag tone={finding.tone as Tone} small dot>
          {texts.t(`mail.tone.${finding.tone}`)}
        </Tag>
      </td>
      <td>
        {texts.t(finding.key, finding.count === undefined ? {} : { count: finding.count })}
        {finding.values.length > 0 && (
          <ul className="ccp-mail-values">
            {finding.values.map((v) => (
              <li key={v} className="ccp-mono ccp-break">
                {v}
              </li>
            ))}
          </ul>
        )}
      </td>
    </tr>
  );
}

export function MailCheck({
  texts,
  base,
}: {
  readonly texts: Texts;
  /** `/api/dns/:account/:domain` */
  readonly base: string;
}) {
  const [checking, setChecking] = useState(false);
  const mail = useLoad(`mail:${base}`, () => api<MailCheckAnswer>(`${base}/mail`));
  const data = mail.data;
  return (
    <section className="ccp-status">
      <SectionTitle
        action={
          <Button
            small
            busy={checking || mail.loading}
            busyText={texts.t("mail.checking")}
            onClick={() => {
              setChecking(true);
              void mail.reload().finally(() => setChecking(false));
            }}
          >
            {texts.t("mail.check")}
          </Button>
        }
      >
        {texts.t("mail.title")}
      </SectionTitle>
      {mail.loading && <p className="ccp-muted">{texts.t("mail.checking")}</p>}
      {mail.error ? <Notice tone="bad">{errorText(texts, mail.error)}</Notice> : null}
      {data && (
        <>
          <p className="ccp-muted">
            {texts.t("mail.lead", { resolver: data.resolver })}{" "}
            {texts.t("mail.checkedAt", {
              time: new Date(data.checkedAt).toLocaleTimeString(),
            })}
          </p>
          <div className="ccp-table-wrap">
            <table className="ccp-table">
              <tbody>
                {data.findings.map((f) => (
                  <Finding key={f.check} texts={texts} finding={f} />
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

/** The middle column of "Checks": websites, then the mail check of each domain. */
export function ChecksList({
  texts,
  account,
  domains,
  chosen,
}: {
  readonly texts: Texts;
  readonly account: AccountView | null;
  readonly domains: Loaded<{ domains: string[] }>;
  readonly chosen: string | undefined;
}) {
  return (
    <>
      <ColumnHead over={account?.name} title={texts.t("workbench.area.checks.name")} />
      <EntryList label={texts.t("workbench.area.checks.name")}>
        <ListEntry
          title={texts.t("checks.websites")}
          href="/workbench/checks/websites"
          current={chosen === "websites"}
        />
      </EntryList>
      <div className="ccp-list-section">
        <SectionTitle>{texts.t("checks.domains")}</SectionTitle>
      </div>
      {domains.loading && <p className="ccp-muted">{texts.t("ccp.loading")}</p>}
      {domains.error ? <Notice tone="bad">{errorText(texts, domains.error)}</Notice> : null}
      <EntryList label={texts.t("checks.domains")}>
        {domains.data?.domains.map((d) => (
          <ListEntry
            key={d}
            title={d}
            href={`/workbench/checks/${encodeURIComponent(d)}`}
            current={d === chosen}
          />
        ))}
      </EntryList>
    </>
  );
}

export function MailCheckPage({
  texts,
  account,
  domain,
}: {
  readonly texts: Texts;
  readonly account: AccountView;
  readonly domain: string;
}) {
  const { narrow } = useWorkbench();
  return (
    <div className="ccp-page">
      <PageHead texts={texts} narrow={narrow} over={texts.t("checks.mail")} title={domain}>
        {texts.t("mail.page.lead")}
      </PageHead>
      <MailCheck
        key={`${account.id}/${domain}`}
        texts={texts}
        base={`/api/dns/${encodeURIComponent(account.id)}/${encodeURIComponent(domain)}`}
      />
    </div>
  );
}
