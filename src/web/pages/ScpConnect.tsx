/**
 * Connecting a customer account to netcup's Server Control Panel: the panel asks netcup for a code,
 * the person confirms it at netcup (the page opens in a new tab), and the panel follows until netcup
 * says yes. The sign-in itself never passes through the panel.
 */
import { Button, ButtonRow, Notice, SectionTitle, Tag } from "@basis-app/ui";
import type { Texts } from "@basis-app/workbench";
import { useEffect, useState } from "react";
import type { AccountView, ScpConnectView } from "../../shared/types.ts";
import { api, errorText } from "../api.ts";

export function ScpConnect({
  texts,
  account,
  onChanged,
}: {
  readonly texts: Texts;
  readonly account: AccountView;
  readonly onChanged: () => Promise<void>;
}) {
  const [flow, setFlow] = useState<ScpConnectView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const base = `/api/netcup-accounts/${encodeURIComponent(account.id)}/scp`;

  useEffect(() => {
    if (flow?.state !== "waiting") return;
    const timer = setTimeout(async () => {
      try {
        const next = await api<ScpConnectView>(base);
        setFlow(next);
        if (next.state === "connected") await onChanged();
      } catch (e) {
        setError(e);
        setFlow(null);
      }
    }, 3_000);
    return () => clearTimeout(timer);
  }, [flow, base, onChanged]);

  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      const started = await api<ScpConnectView>(base, { method: "POST" });
      setFlow(started);
      if (started.state === "waiting") {
        window.open(
          started.verificationUriComplete ?? started.verificationUri,
          "_blank",
          "noopener",
        );
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (!confirm(texts.t("ccp.scp.disconnect.ask", { name: account.name }))) return;
    setBusy(true);
    setError(null);
    try {
      await api(base, { method: "DELETE" });
      setFlow(null);
      await onChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SectionTitle>{texts.t("ccp.account.scp")}</SectionTitle>
      <p className="ccp-muted">{texts.t("ccp.scp.lead")}</p>
      {error ? <Notice tone="bad">{errorText(texts, error)}</Notice> : null}
      {flow?.state === "waiting" && (
        <Notice tone="info">
          {texts.t("ccp.scp.waiting")}{" "}
          <a
            href={flow.verificationUriComplete ?? flow.verificationUri}
            target="_blank"
            rel="noopener noreferrer"
          >
            {texts.t("ccp.scp.open")}
          </a>{" "}
          <Tag tone="info">
            <span className="ccp-mono">{flow.userCode}</span>
          </Tag>
        </Notice>
      )}
      {flow?.state === "connected" && <Notice tone="good">{texts.t("ccp.scp.connected")}</Notice>}
      {flow?.state === "expired" && <Notice tone="warn">{texts.t("ccp.scp.expired")}</Notice>}
      {flow?.state === "denied" && <Notice tone="warn">{texts.t("ccp.scp.denied")}</Notice>}
      <ButtonRow>
        {account.scp ? (
          <Button kind="danger" small busy={busy} onClick={() => void disconnect()}>
            {texts.t("ccp.scp.disconnect")}
          </Button>
        ) : (
          <Button
            kind="primary"
            small
            busy={busy}
            disabled={flow?.state === "waiting"}
            onClick={() => void connect()}
          >
            {texts.t("ccp.scp.connect")}
          </Button>
        )}
      </ButtonRow>
    </>
  );
}
