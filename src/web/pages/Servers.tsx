/**
 * "Servers" of the chosen customer account. The SCP REST API comes in the next step; until then
 * only the demo accounts have servers, so the screens can be judged already.
 */
import { ColumnHead, EntryList, Facts, ListEntry, Notice, Tag } from "@basis-app/ui";
import { PageHead, useWorkbench, type Texts } from "@basis-app/workbench";
import type { ServersAnswer, ServerView } from "../../shared/types.ts";
import { errorText } from "../api.ts";
import type { Loaded } from "../state.ts";

const stateTone = { running: "good", stopped: "warn", unknown: "muted" } as const;

function State({ texts, server }: { readonly texts: Texts; readonly server: ServerView }) {
  return (
    <Tag tone={stateTone[server.state]} small dot>
      {texts.t(`ccp.servers.${server.state}`)}
    </Tag>
  );
}

export function ServerList({
  texts,
  answer,
  chosen,
}: {
  readonly texts: Texts;
  readonly answer: Loaded<ServersAnswer>;
  readonly chosen: string | undefined;
}) {
  return (
    <>
      <ColumnHead title={texts.t("ccp.servers.title")} />
      {answer.loading && <p className="ccp-muted">{texts.t("ccp.loading")}</p>}
      {answer.error ? <Notice tone="bad">{errorText(texts, answer.error)}</Notice> : null}
      {answer.data && !answer.data.available && (
        <Notice tone="info">{texts.t("ccp.servers.notYet")}</Notice>
      )}
      {answer.data?.available && answer.data.servers.length === 0 && (
        <Notice tone="info">{texts.t("ccp.servers.empty")}</Notice>
      )}
      <EntryList label={texts.t("ccp.servers.title")}>
        {answer.data?.servers.map((s) => (
          <ListEntry
            key={s.id}
            title={s.nickname || s.name}
            id={s.name}
            tag={<State texts={texts} server={s} />}
            sub={`${s.product} · ${s.location}`}
            href={`/workbench/servers/${encodeURIComponent(s.id)}`}
            current={s.id === chosen}
          />
        ))}
      </EntryList>
    </>
  );
}

export function ServerPage({
  texts,
  server,
}: {
  readonly texts: Texts;
  readonly server: ServerView | undefined;
}) {
  const { narrow } = useWorkbench();
  if (!server) return <Notice tone="bad">{texts.t("error.notFound")}</Notice>;
  const gib = (value: number) => texts.t("ccp.servers.gib", { value });
  return (
    <div className="ccp-page">
      <PageHead
        texts={texts}
        narrow={narrow}
        over={server.name}
        title={server.nickname || server.name}
      />
      <Facts
        framed
        rows={[
          { label: texts.t("ccp.servers.state"), value: <State texts={texts} server={server} /> },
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
