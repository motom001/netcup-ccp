/**
 * Changing the records of a zone in three steps: edit the list, see the preview the server made
 * against the records at netcup right now, then send. Nothing goes to netcup before the person
 * pressed "Send to netcup" under the preview.
 */
import {
  Button,
  ButtonRow,
  Notice,
  SAVE_BAR_TEXTS_DE,
  SAVE_BAR_TEXTS_EN,
  SaveBar,
  SectionTitle,
  Tag,
  useDraft,
} from "@basis-app/ui";
import type { Texts } from "@basis-app/workbench";
import { useRef, useState } from "react";
import {
  RECORD_TYPES,
  recordProblem,
  withPriority,
  type RecordChange,
  type RecordInput,
} from "../../shared/dns.ts";
import type { DnsPreview, DnsRecord, ZoneAnswer } from "../../shared/types.ts";
import { ApiFailure, api, errorText } from "../api.ts";

interface Row extends RecordInput {
  /** Only for React: new rows have no id yet. */
  readonly key: string;
}

const rowsOf = (records: readonly DnsRecord[]): Row[] =>
  records.map((r) => ({
    key: `id-${r.id}`,
    id: r.id,
    hostname: r.hostname,
    type: r.type,
    priority: r.priority,
    destination: r.destination,
  }));

const inputOf = ({ key: _key, ...record }: Row): RecordInput => record;

export function RecordsEditor({
  texts,
  base,
  records,
  onDone,
  onCancel,
}: {
  readonly texts: Texts;
  /** `/api/dns/<account>/<domain>` */
  readonly base: string;
  readonly records: readonly DnsRecord[];
  readonly onDone: (answer: ZoneAnswer) => void;
  readonly onCancel: () => void;
}) {
  const saved = useRef(rowsOf(records)).current;
  const [rows, setRows] = useState<Row[]>(saved);
  const [preview, setPreview] = useState<DnsPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; stale: boolean } | null>(null);
  const counter = useRef(0);
  const saveTexts = texts.language.startsWith("de") ? SAVE_BAR_TEXTS_DE : SAVE_BAR_TEXTS_EN;
  const draft = useDraft(saved, rows, {
    reset: () => setRows(saved),
    close: onCancel,
    texts: saveTexts,
  });

  const problems = rows.map((r) => recordProblem(r));
  const invalid = problems.some((p) => p !== null);

  const change = (key: string, part: keyof RecordInput, value: string) => {
    setError(null);
    setRows((now) => now.map((r) => (r.key === key ? { ...r, [part]: value } : r)));
  };
  const add = () => {
    counter.current += 1;
    setRows((now) => [
      ...now,
      { key: `new-${counter.current}`, hostname: "", type: "A", priority: "", destination: "" },
    ]);
  };
  const remove = (key: string) => setRows((now) => now.filter((r) => r.key !== key));

  const fail = (e: unknown) =>
    setError({
      text: errorText(texts, e),
      stale: e instanceof ApiFailure && e.key === "dns.error.zoneChanged",
    });

  const makePreview = async () => {
    setBusy(true);
    setError(null);
    try {
      setPreview(
        await api<DnsPreview>(`${base}/preview`, {
          method: "POST",
          body: { records: rows.map(inputOf) },
        }),
      );
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const answer = await api<ZoneAnswer>(`${base}/apply`, {
        method: "POST",
        body: { records: rows.map(inputOf), basis: preview.basis },
      });
      onDone(answer);
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  };

  if (preview) {
    return (
      <div className="ccp-page">
        <SectionTitle>{texts.t("ccp.dns.preview")}</SectionTitle>
        {preview.changes.length === 0 ? (
          <Notice tone="info">{texts.t("dns.error.nothing")}</Notice>
        ) : (
          <>
            <p className="ccp-muted">
              {texts.t("ccp.dns.preview.lead", { count: preview.changes.length })}
            </p>
            <ul className="ccp-changes">
              {preview.changes.map((c, i) => (
                <ChangeLine key={i} texts={texts} change={c} />
              ))}
            </ul>
          </>
        )}
        {error && (
          <Notice tone={error.stale ? "warn" : "bad"}>
            {error.text}
            {error.stale && (
              <>
                {" "}
                <Button kind="link" small onClick={onCancel}>
                  {texts.t("ccp.dns.reload")}
                </Button>
              </>
            )}
          </Notice>
        )}
        <ButtonRow>
          <Button kind="secondary" onClick={() => setPreview(null)} disabled={busy}>
            {texts.t("ccp.dns.back")}
          </Button>
          <Button
            kind="primary"
            busy={busy}
            busyText={texts.t("ccp.dns.sending")}
            disabled={preview.changes.length === 0 || preview.problems.length > 0}
            onClick={() => void send()}
          >
            {texts.t("ccp.dns.send")}
          </Button>
        </ButtonRow>
      </div>
    );
  }

  return (
    <form
      className="ccp-page"
      onKeyDown={draft.onKeyDown}
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid) void makePreview();
      }}
    >
      <SectionTitle
        action={
          <Button kind="create" small onClick={add}>
            {texts.t("ccp.dns.add")}
          </Button>
        }
      >
        {texts.t("ccp.dns.records")}
      </SectionTitle>
      <div className="ccp-table-wrap">
        <table className="ccp-table ccp-table--edit">
          <thead>
            <tr>
              <th>{texts.t("ccp.dns.host")}</th>
              <th>{texts.t("ccp.dns.type")}</th>
              <th>{texts.t("ccp.dns.priority")}</th>
              <th>{texts.t("ccp.dns.destination")}</th>
              <th>
                <span className="ba-sr">{texts.t("ccp.dns.remove")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const problem = problems[i];
              const label = (part: string) => `${texts.t(part)} ${i + 1}`;
              return [
                <tr key={r.key} className={problem ? "ccp-row--bad" : undefined}>
                  <td>
                    <input
                      aria-label={label("ccp.dns.host")}
                      value={r.hostname}
                      placeholder="@"
                      spellCheck={false}
                      onChange={(e) => change(r.key, "hostname", e.target.value)}
                    />
                  </td>
                  <td>
                    <select
                      aria-label={label("ccp.dns.type")}
                      value={r.type}
                      onChange={(e) => change(r.key, "type", e.target.value)}
                    >
                      {RECORD_TYPES.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input
                      aria-label={label("ccp.dns.priority")}
                      className="ccp-narrow"
                      inputMode="numeric"
                      value={withPriority(r.type) ? r.priority : ""}
                      disabled={!withPriority(r.type)}
                      onChange={(e) => change(r.key, "priority", e.target.value)}
                    />
                  </td>
                  <td>
                    <input
                      aria-label={label("ccp.dns.destination")}
                      className="ccp-wide"
                      value={r.destination}
                      spellCheck={false}
                      onChange={(e) => change(r.key, "destination", e.target.value)}
                    />
                  </td>
                  <td>
                    <Button kind="danger" small onClick={() => remove(r.key)}>
                      <span aria-hidden="true">✕</span>
                      <span className="ba-sr">{label("ccp.dns.remove")}</span>
                    </Button>
                  </td>
                </tr>,
                problem && (r.destination !== "" || r.id) ? (
                  <tr key={`${r.key}-problem`} className="ccp-row-problem">
                    <td colSpan={5}>{texts.t(problem)}</td>
                  </tr>
                ) : null,
              ];
            })}
          </tbody>
        </table>
      </div>
      {error && <Notice tone={error.stale ? "warn" : "bad"}>{error.text}</Notice>}
      <SaveBar
        draft={draft}
        texts={saveTexts}
        busy={busy}
        invalid={invalid}
        mainLabel={texts.t("ccp.dns.toPreview")}
        extra={
          <Button kind="secondary" onClick={onCancel}>
            {texts.t("ccp.dns.cancel")}
          </Button>
        }
      />
    </form>
  );
}

const describe = (r: RecordInput | DnsRecord) =>
  `${r.hostname} ${r.type}${withPriority(r.type) && r.priority ? ` ${r.priority}` : ""} ${r.destination}`;

function ChangeLine({ texts, change }: { readonly texts: Texts; readonly change: RecordChange }) {
  const tone = { add: "good", change: "info", delete: "bad" } as const;
  return (
    <li className={`ccp-change ccp-change--${change.kind}`}>
      <Tag tone={tone[change.kind]} small>
        {texts.t(`ccp.dns.change.${change.kind}`)}
      </Tag>
      {change.kind === "change" ? (
        <span className="ccp-mono">
          <del>{describe(change.before)}</del>
          <span aria-hidden="true"> → </span>
          <ins>{describe(change.after)}</ins>
        </span>
      ) : change.kind === "add" ? (
        <ins className="ccp-mono">{describe(change.after)}</ins>
      ) : (
        <del className="ccp-mono">{describe(change.before)}</del>
      )}
    </li>
  );
}
