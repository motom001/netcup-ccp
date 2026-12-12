/**
 * "Mail check": MX, SPF, DKIM, DMARC and DNSSEC of a domain as a public resolver answers them, each
 * with a verdict. Asked when the page opens and on demand.
 */
import { Button, Notice, SectionTitle, Tag, type Tone } from "@basis-app/ui";
import type { Texts } from "@basis-app/workbench";
import { useState } from "react";
import type { MailCheck as MailCheckAnswer, MailFinding } from "../../shared/types.ts";
import { api, errorText } from "../api.ts";
import { useLoad } from "../state.ts";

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
