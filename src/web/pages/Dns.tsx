/** "DNS": the domains of the chosen customer account, and a zone with its records (CCP API). */
import {
  Button,
  ColumnHead,
  EntryList,
  Facts,
  ListEntry,
  Notice,
  SectionTitle,
  Tag,
} from "@basis-app/ui";
import { useState } from "react";
import { RecordsEditor } from "./RecordsEditor.tsx";
import { PublishStatus } from "./PublishStatus.tsx";
import { MailCheck } from "./MailCheck.tsx";
import { PageHead, useWorkbench, type Texts } from "@basis-app/workbench";
import type { AccountView, ZoneAnswer } from "../../shared/types.ts";
import { api, errorText } from "../api.ts";
import { useLoad, type Loaded } from "../state.ts";

export function DomainList({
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
      <ColumnHead over={account?.name} title={texts.t("ccp.dns.title")} />
      {!account && <Notice tone="info">{texts.t("ccp.account.none")}</Notice>}
      {domains.loading && <p className="ccp-muted">{texts.t("ccp.loading")}</p>}
      {domains.error ? <Notice tone="bad">{errorText(texts, domains.error)}</Notice> : null}
      {domains.data?.domains.length === 0 && account && (
        <Notice tone="info">
          {texts.t("ccp.dns.empty")}{" "}
          <a href={`/workbench/netcup-accounts/${encodeURIComponent(account.id)}`}>
            {texts.t("ccp.dns.addDomains")}
          </a>
        </Notice>
      )}
      <EntryList label={texts.t("ccp.dns.title")}>
        {domains.data?.domains.map((d) => (
          <ListEntry
            key={d}
            title={d}
            href={`/workbench/dns/${encodeURIComponent(d)}`}
            current={d === chosen}
          />
        ))}
      </EntryList>
    </>
  );
}

export function ZonePage({
  texts,
  account,
  domain,
}: {
  readonly texts: Texts;
  readonly account: AccountView;
  readonly domain: string;
}) {
  const { narrow } = useWorkbench();
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [sentAt, setSentAt] = useState<number | null>(null);
  const base = `/api/dns/${encodeURIComponent(account.id)}/${encodeURIComponent(domain)}`;
  const zone = useLoad(`zone:${account.id}:${domain}`, () =>
    api<ZoneAnswer>(`/api/dns/${encodeURIComponent(account.id)}/${encodeURIComponent(domain)}`),
  );
  return (
    <div className="ccp-page">
      <PageHead texts={texts} narrow={narrow} over={texts.t("ccp.dns.zone")} title={domain} />
      {zone.loading && <p className="ccp-muted">{texts.t("ccp.loading")}</p>}
      {zone.error ? <Notice tone="bad">{errorText(texts, zone.error)}</Notice> : null}
      {zone.data && (
        <>
          <Facts
            framed
            rows={[
              {
                label: texts.t("ccp.dns.api"),
                value: (
                  <Tag tone={zone.data.zone.api === "ccp" ? "warn" : "info"} small>
                    {texts.t(`ccp.dns.api.${zone.data.zone.api ?? "ccp"}`)}
                  </Tag>
                ),
              },
              ...(zone.data.zone.revision
                ? [
                    {
                      label: texts.t("ccp.dns.revision"),
                      value: zone.data.zone.revision.state,
                    },
                  ]
                : []),
              ...(
                [
                  ["ccp.dns.ttl", zone.data.zone.ttl],
                  ["ccp.dns.serial", zone.data.zone.serial],
                  ["ccp.dns.refresh", zone.data.zone.refresh],
                  ["ccp.dns.retry", zone.data.zone.retry],
                  ["ccp.dns.expire", zone.data.zone.expire],
                ] as const
              )
                .filter(([, value]) => value !== "")
                .map(([label, value]) => ({ label: texts.t(label), value })),
              ...(zone.data.zone.api === "rest"
                ? []
                : [
                    {
                      label: texts.t("ccp.dns.dnssec"),
                      value: (
                        <Tag tone={zone.data.zone.dnssec ? "good" : "muted"} small dot>
                          {texts.t(zone.data.zone.dnssec ? "ccp.yes" : "ccp.no")}
                        </Tag>
                      ),
                    },
                  ]),
            ]}
          />
          {saved && <Notice tone="good">{saved}</Notice>}
          {editing ? (
            <RecordsEditor
              texts={texts}
              base={base}
              records={zone.data.records}
              onCancel={() => {
                setEditing(false);
                void zone.reload();
              }}
              onDone={(answer) => {
                setEditing(false);
                setSaved(texts.t("ccp.dns.saved", { serial: answer.zone.serial }));
                setSentAt(Date.now());
                void zone.reload();
              }}
            />
          ) : (
            <>
              <SectionTitle
                action={
                  <Button
                    kind="primary"
                    small
                    onClick={() => {
                      setSaved(null);
                      setEditing(true);
                    }}
                  >
                    {texts.t("ccp.dns.edit")}
                  </Button>
                }
              >
                {texts.t("ccp.dns.records")}
              </SectionTitle>
              {zone.data.records.length === 0 ? (
                <p className="ccp-muted">{texts.t("ccp.dns.records.none")}</p>
              ) : (
                <div className="ccp-table-wrap">
                  <table className="ccp-table">
                    <thead>
                      <tr>
                        <th>{texts.t("ccp.dns.host")}</th>
                        <th>{texts.t("ccp.dns.type")}</th>
                        <th>{texts.t("ccp.dns.priority")}</th>
                        <th>{texts.t("ccp.dns.destination")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {zone.data.records.map((r) => (
                        <tr key={r.id || `${r.hostname}-${r.type}-${r.destination}`}>
                          <td className="ccp-mono">{r.hostname}</td>
                          <td>
                            <Tag tone="info" small>
                              {r.type}
                            </Tag>
                          </td>
                          <td>{r.type === "MX" || r.type === "SRV" ? r.priority : ""}</td>
                          <td className="ccp-mono ccp-break">{r.destination}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <PublishStatus texts={texts} base={base} domain={domain} watchSince={sentAt} />
              <MailCheck texts={texts} base={base} />
            </>
          )}
        </>
      )}
    </div>
  );
}
