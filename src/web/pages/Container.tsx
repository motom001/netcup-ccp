/** "Container and environment": what the container was started with, and how to set it. */
import { Facts, Notice, SectionTitle, Tag } from "@basis-app/ui";
import { PageHead, useWorkbench, type Texts } from "@basis-app/workbench";
import type { ContainerView } from "../../shared/types.ts";
import { api, errorText } from "../api.ts";
import { useLoad } from "../state.ts";

const EXAMPLE = `docker run -d --name netcup-ccp -p 8080:8080 \\
  -e ADMIN_PASSWORD_FILE=/run/secrets/admin \\
  -e NETCUP_ACCOUNTS=private,family \\
  -e NETCUP_PRIVATE_NAME=Privat \\
  -e NETCUP_PRIVATE_CUSTOMER_NUMBER=10001 \\
  -e NETCUP_PRIVATE_API_KEY_FILE=/run/secrets/private_key \\
  -e NETCUP_PRIVATE_API_PASSWORD_FILE=/run/secrets/private_password \\
  -e NETCUP_PRIVATE_DOMAINS=example.org,example.net \\
  -e NETCUP_FAMILY_CUSTOMER_NUMBER=10002 \\
  …
  ghcr.io/motom001/netcup-ccp:next`;

export function ContainerPage({ texts }: { readonly texts: Texts }) {
  const { narrow } = useWorkbench();
  const view = useLoad("container", () => api<ContainerView>("/api/container"));
  const on = (value: boolean, yes: string, no: string) => (
    <Tag tone={value ? "good" : "warn"} small dot>
      {texts.t(value ? yes : no)}
    </Tag>
  );
  return (
    <div className="ccp-page">
      <PageHead texts={texts} narrow={narrow} title={texts.t("workbench.area.container.name")}>
        {texts.t("ccp.container.lead")}
      </PageHead>
      {view.error ? <Notice tone="bad">{errorText(texts, view.error)}</Notice> : null}
      {view.data && (
        <Facts
          framed
          rows={[
            { label: texts.t("ccp.container.version"), value: view.data.version },
            {
              label: texts.t("ccp.container.data"),
              value: view.data.dataDirProblem ? (
                <Tag tone="bad" small dot>
                  {view.data.dataDirProblem.dir}: {texts.t("ccp.container.dataProblem")}
                </Tag>
              ) : view.data.dataDir ? (
                <code>{view.data.dataDir}</code>
              ) : (
                <Tag tone="info" small>
                  {texts.t("ccp.container.data.none")}
                </Tag>
              ),
            },
            {
              label: texts.t("ccp.container.login"),
              value: on(
                view.data.loginRequired,
                "ccp.container.login.on",
                "ccp.container.login.off",
              ),
            },
            {
              label: texts.t("ccp.container.accounts"),
              value: texts.t("ccp.container.accounts.value", {
                env: view.data.accountsFromEnv,
                stored: view.data.accountsStored,
              }),
            },
            {
              label: texts.t("ccp.container.demo"),
              value: texts.t(view.data.demo ? "ccp.yes" : "ccp.no"),
            },
          ]}
        />
      )}
      <SectionTitle>{texts.t("ccp.container.example")}</SectionTitle>
      <pre className="ccp-code">{EXAMPLE}</pre>
    </div>
  );
}
