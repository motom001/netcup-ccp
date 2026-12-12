/**
 * "Publication": how far the zone's records have got. Per record set: netcup → the zone's name servers →
 * public resolvers. Checks again every few seconds after a change until every changed set is seen everywhere.
 */
import { Button, Notice, SectionTitle, Tag, type Tone } from "@basis-app/ui";
import type { Texts } from "@basis-app/workbench";
import { useEffect, useState } from "react";
import type {
  PublishStage,
  RecordSetStatus,
  ServerAnswer,
  ZoneStatus,
} from "../../shared/types.ts";
import { api, errorText } from "../api.ts";
import { useLoad } from "../state.ts";

const STAGE_TONE: Record<PublishStage, Tone> = {
  queued: "warn",
  saved: "info",
  nameservers: "info",
  global: "good",
};

/** Seconds between checks while a change is on its way, and how long to keep checking. */
const EVERY_MS = 5_000;
const AT_MOST_MS = 30 * 60_000;

/** The time, with the date when it is not today. */
const time = (iso: string) => {
  const at = new Date(iso);
  return at.toDateString() === new Date().toDateString()
    ? at.toLocaleTimeString()
    : at.toLocaleString();
};

function Mark({ texts, answer }: { readonly texts: Texts; readonly answer: ServerAnswer }) {
  const title = `${answer.name} (${answer.address}): ${
    answer.error
      ? texts.t("ccp.status.noAnswer", { error: answer.error })
      : answer.values.length > 0
        ? answer.values.join(" · ")
        : texts.t("ccp.status.empty")
  }`;
  const tone: Tone = answer.match === true ? "good" : answer.match === false ? "warn" : "muted";
  return (
    <Tag tone={tone} small dot title={title}>
      {answer.name}
    </Tag>
  );
}

/**
 * A link to check a set from outside with dnschecker.org (resolvers around the world), with the
 * expected value when there is exactly one. Wildcards have no name to ask for.
 */
export function externalCheck(set: RecordSetStatus, domain: string): string | null {
  const host = set.hostname.trim().toLowerCase();
  if (host.includes("*")) return null;
  const name = host === "@" || host === "" ? domain : `${host}.${domain}`;
  const expected = set.expected.length === 1 ? set.expected[0]!.replace(/\.$/u, "") : null;
  const value = expected && !/[\s/"]/u.test(expected) ? `/${encodeURIComponent(expected)}` : "";
  return `https://dnschecker.org/#${set.type}/${name}${value}`;
}

function SetRow({
  texts,
  set,
  domain,
}: {
  readonly texts: Texts;
  readonly set: RecordSetStatus;
  readonly domain: string;
}) {
  const external = set.checked ? externalCheck(set, domain) : null;
  return (
    <tr>
      <td className="ccp-mono">
        {set.hostname}
        {set.changed && (
          <>
            {" "}
            <Tag tone="info" small>
              {texts.t("ccp.status.changed")}
            </Tag>
          </>
        )}
      </td>
      <td>{set.type}</td>
      <td className="ccp-mono ccp-break ccp-expected">
        {set.expected.length > 0 ? (
          set.expected.join(" · ")
        ) : (
          <span className="ccp-muted">{texts.t("ccp.status.deleted")}</span>
        )}
      </td>
      <td>
        {set.checked ? (
          <Tag tone={STAGE_TONE[set.stage]} small dot>
            {texts.t(`ccp.status.stage.${set.stage}`)}
          </Tag>
        ) : (
          <Tag tone="muted" small>
            {texts.t("ccp.status.notChecked")}
          </Tag>
        )}
      </td>
      <td>
        <span className="ccp-marks">
          {set.nameservers.map((a) => (
            <Mark key={a.address} texts={texts} answer={a} />
          ))}
        </span>
      </td>
      <td>
        <span className="ccp-marks">
          {set.resolvers.map((a) => (
            <Mark key={a.address} texts={texts} answer={a} />
          ))}
          {external && (
            <a
              href={external}
              target="_blank"
              rel="noopener noreferrer"
              className="ccp-external"
              title="dnschecker.org"
            >
              {texts.t("ccp.status.external")}
            </a>
          )}
        </span>
      </td>
    </tr>
  );
}

export function PublishStatus({
  texts,
  base,
  domain,
  watchSince,
}: {
  readonly texts: Texts;
  readonly domain: string;
  /** `/api/dns/:account/:domain` */
  readonly base: string;
  /** When a change was sent from this page; checks repeat from then on. */
  readonly watchSince: number | null;
}) {
  const [all, setAll] = useState(false);
  const [checking, setChecking] = useState(false);
  const status = useLoad(`status:${base}:${watchSince ?? ""}`, () =>
    api<ZoneStatus>(`${base}/status`),
  );
  const data = status.data;
  const changed = data?.sets.filter((s) => s.changed) ?? [];
  const onItsWay = changed.some((s) => s.checked && s.stage !== "global");

  useEffect(() => {
    if (watchSince === null || !onItsWay) return;
    if (Date.now() - watchSince > AT_MOST_MS) return;
    const timer = setTimeout(() => void status.reload(), EVERY_MS);
    return () => clearTimeout(timer);
  }, [watchSince, onItsWay, data, status]);

  const shown = all || changed.length === 0 ? (data?.sets ?? []) : changed;
  return (
    <section className="ccp-status">
      <SectionTitle
        action={
          <Button
            small
            busy={checking || status.loading}
            busyText={texts.t("ccp.status.checking")}
            onClick={() => {
              setChecking(true);
              void status.reload().finally(() => setChecking(false));
            }}
          >
            {texts.t("ccp.status.check")}
          </Button>
        }
      >
        {texts.t("ccp.status.title")}
      </SectionTitle>
      {status.loading && <p className="ccp-muted">{texts.t("ccp.status.checking")}</p>}
      {status.error ? <Notice tone="bad">{errorText(texts, status.error)}</Notice> : null}
      {data && (
        <>
          <p className="ccp-muted">
            {texts.t("ccp.status.lead")}{" "}
            {texts.t("ccp.status.checkedAt", { time: time(data.checkedAt) })}
            {onItsWay && watchSince !== null && <> · {texts.t("ccp.status.watching")}</>}
          </p>
          {data.changedAt && (
            <p className="ccp-muted">
              {texts.t("ccp.status.sentAt", { time: time(data.changedAt) })}
              {data.latestEverywhere &&
                ` · ${texts.t("ccp.status.latest", { time: time(data.latestEverywhere) })}`}
            </p>
          )}
          {data.nameservers.length === 0 ? (
            <Notice tone="warn">{texts.t("ccp.status.noNameservers")}</Notice>
          ) : (
            <div className="ccp-marks">
              <span className="ccp-muted">{texts.t("ccp.status.serials")}</span>
              <Tag tone="info" small>
                netcup {data.serial}
              </Tag>
              {data.nameservers.map((n) => (
                <Tag
                  key={n.address}
                  tone={
                    n.serial === null ? "muted" : String(n.serial) === data.serial ? "good" : "warn"
                  }
                  small
                  dot
                  title={n.address}
                >
                  {n.name} {n.serial ?? "–"}
                </Tag>
              ))}
            </div>
          )}
          {shown.length > 0 && (
            <div className="ccp-table-wrap">
              <table className="ccp-table">
                <thead>
                  <tr>
                    <th>{texts.t("ccp.dns.host")}</th>
                    <th>{texts.t("ccp.dns.type")}</th>
                    <th>{texts.t("ccp.status.expected")}</th>
                    <th>{texts.t("ccp.status.stage")}</th>
                    <th>{texts.t("ccp.status.nameservers")}</th>
                    <th>{texts.t("ccp.status.resolvers")}</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((s) => (
                    <SetRow key={`${s.hostname} ${s.type}`} texts={texts} set={s} domain={domain} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {changed.length > 0 && changed.length < data.sets.length && (
            <Button small kind="link" onClick={() => setAll(!all)}>
              {texts.t(all ? "ccp.status.onlyChanged" : "ccp.status.all", {
                count: data.sets.length,
              })}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
