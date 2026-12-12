/**
 * "Servers" of the chosen customer account, from netcup's Server Control Panel (SCP REST API):
 * list with live state, details, and start / shut down / power off / restart with the task's
 * progress. Accounts not connected to the SCP get a way to connect.
 */
import {
  Button,
  ButtonRow,
  ColumnHead,
  EntryList,
  Facts,
  ListEntry,
  Notice,
  Tag,
} from "@basis-app/ui";
import { PageHead, useWorkbench, type Texts } from "@basis-app/workbench";
import { useEffect, useState } from "react";
import type {
  AccountView,
  ServerAction,
  ServersAnswer,
  ServerView,
  TaskView,
} from "../../shared/types.ts";
import { api, errorText } from "../api.ts";
import type { Loaded } from "../state.ts";

const stateTone = { running: "good", stopped: "warn", unknown: "muted" } as const;

function State({ texts, server }: { readonly texts: Texts; readonly server: ServerView }) {
  return (
    <Tag
      tone={stateTone[server.state]}
      small
      dot
      {...(server.stateRaw ? { title: server.stateRaw } : {})}
    >
      {texts.t(`ccp.servers.${server.state}`)}
    </Tag>
  );
}

/** "3 Tage 4 Std." from seconds. */
function uptime(texts: Texts, seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  if (days > 0) return texts.t("ccp.servers.uptime.days", { days, hours });
  if (hours > 0) return texts.t("ccp.servers.uptime.hours", { hours, minutes });
  return texts.t("ccp.servers.uptime.minutes", { minutes });
}

export function ServerList({
  texts,
  account,
  answer,
  chosen,
}: {
  readonly texts: Texts;
  readonly account: AccountView | null;
  readonly answer: Loaded<ServersAnswer>;
  readonly chosen: string | undefined;
}) {
  return (
    <>
      <ColumnHead over={account?.name} title={texts.t("ccp.servers.title")} />
      {answer.loading && <p className="ccp-muted">{texts.t("ccp.loading")}</p>}
      {answer.error ? <Notice tone="bad">{errorText(texts, answer.error)}</Notice> : null}
      {answer.data && !answer.data.connected && account && (
        <Notice tone="info">
          {texts.t("ccp.servers.notConnected")}{" "}
          <a href={`/workbench/netcup-accounts/${encodeURIComponent(account.id)}`}>
            {texts.t("ccp.scp.connect")}
          </a>
        </Notice>
      )}
      {answer.data?.connected && answer.data.servers.length === 0 && (
        <Notice tone="info">{texts.t("ccp.servers.empty")}</Notice>
      )}
      <EntryList label={texts.t("ccp.servers.title")}>
        {answer.data?.servers.map((s) => (
          <ListEntry
            key={s.id}
            title={s.nickname || s.name}
            id={s.name}
            tag={<State texts={texts} server={s} />}
            sub={[s.product, s.location].filter(Boolean).join(" · ")}
            href={`/workbench/servers/${encodeURIComponent(s.id)}`}
            current={s.id === chosen}
          />
        ))}
      </EntryList>
    </>
  );
}

/** Actions that need a "really?" first, and their buttons. */
const ACTIONS: readonly {
  action: ServerAction;
  when: "running" | "stopped";
  kind: "primary" | "secondary" | "danger";
}[] = [
  { action: "start", when: "stopped", kind: "primary" },
  { action: "shutdown", when: "running", kind: "secondary" },
  { action: "reset", when: "running", kind: "secondary" },
  { action: "poweroff", when: "running", kind: "danger" },
];

export function ServerPage({
  texts,
  account,
  server,
  onChanged,
}: {
  readonly texts: Texts;
  readonly account: AccountView;
  readonly server: ServerView | undefined;
  readonly onChanged: () => Promise<void>;
}) {
  const { narrow } = useWorkbench();
  const [task, setTask] = useState<(TaskView & { action: ServerAction }) | null>(null);
  const [message, setMessage] = useState<{ tone: "good" | "bad"; text: string } | null>(null);
  const base = `/api/servers/${encodeURIComponent(account.id)}`;

  // Follow the task until it is done, then load the servers again.
  useEffect(() => {
    if (!task || task.done) return;
    const timer = setTimeout(async () => {
      try {
        const next = await api<TaskView>(`${base}/tasks/${encodeURIComponent(task.uuid)}`);
        setTask({ ...next, action: task.action });
        if (next.done) {
          setMessage(
            next.failed
              ? {
                  tone: "bad",
                  text: texts.t("ccp.servers.task.failed", { message: next.message ?? next.state }),
                }
              : { tone: "good", text: texts.t(`ccp.servers.done.${task.action}`) },
          );
          await onChanged();
        }
      } catch (error) {
        setTask(null);
        setMessage({ tone: "bad", text: errorText(texts, error) });
      }
    }, 2_000);
    return () => clearTimeout(timer);
  }, [task, base, texts, onChanged]);

  if (!server) return <Notice tone="bad">{texts.t("error.notFound")}</Notice>;
  const busy = task !== null && !task.done;

  const run = async (action: ServerAction) => {
    const name = server.nickname || server.name;
    if (!confirm(texts.t(`ccp.servers.ask.${action}`, { name }))) return;
    setMessage(null);
    try {
      const answer = await api<{ task: TaskView | null }>(
        `${base}/${encodeURIComponent(server.id)}/action`,
        { method: "POST", body: { action } },
      );
      if (answer.task) setTask({ ...answer.task, action });
      else {
        setMessage({ tone: "good", text: texts.t(`ccp.servers.done.${action}`) });
        await onChanged();
      }
    } catch (error) {
      setMessage({ tone: "bad", text: errorText(texts, error) });
    }
  };

  const gib = (value: number) => texts.t("ccp.servers.gib", { value });
  const available = ACTIONS.filter((a) => a.when === server.state);
  return (
    <div className="ccp-page">
      <PageHead
        texts={texts}
        narrow={narrow}
        over={server.name}
        title={server.nickname || server.name}
      />
      {server.disabled && <Notice tone="warn">{texts.t("ccp.servers.disabled")}</Notice>}
      {server.rescue && <Notice tone="warn">{texts.t("ccp.servers.rescue")}</Notice>}
      {server.throttled && <Notice tone="warn">{texts.t("ccp.servers.throttled")}</Notice>}
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {task && !task.done && (
        <Notice tone="info">
          {texts.t(`ccp.servers.running.${task.action}`)} ({task.state})
        </Notice>
      )}
      {available.length > 0 && (
        <ButtonRow>
          {available.map((a) => (
            <Button
              key={a.action}
              kind={a.kind}
              small
              disabled={busy}
              onClick={() => void run(a.action)}
            >
              {texts.t(`ccp.servers.action.${a.action}`)}
            </Button>
          ))}
        </ButtonRow>
      )}
      <Facts
        framed
        rows={[
          { label: texts.t("ccp.servers.state"), value: <State texts={texts} server={server} /> },
          ...(server.uptimeSeconds !== null && server.state === "running"
            ? [{ label: texts.t("ccp.servers.uptime"), value: uptime(texts, server.uptimeSeconds) }]
            : []),
          ...(server.hostname
            ? [
                {
                  label: texts.t("ccp.servers.hostname"),
                  value: <span className="ccp-mono">{server.hostname}</span>,
                },
              ]
            : []),
          { label: texts.t("ccp.servers.product"), value: server.product },
          { label: texts.t("ccp.servers.location"), value: server.location },
          {
            label: texts.t("ccp.servers.ipv4"),
            value: <span className="ccp-mono">{server.ipv4.join(", ")}</span>,
          },
          {
            label: texts.t("ccp.servers.ipv6"),
            value: <span className="ccp-mono">{server.ipv6.join(", ")}</span>,
          },
          { label: texts.t("ccp.servers.cores"), value: server.cores },
          { label: texts.t("ccp.servers.memory"), value: gib(server.memoryGiB) },
          { label: texts.t("ccp.servers.disk"), value: gib(server.diskGiB) },
        ]}
      />
    </div>
  );
}
