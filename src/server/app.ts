/**
 * The panel's server as one Web `Request` → `Response` handler (like @basis-app, ADR 0001): the
 * Workbench's own routes, sign-in, customer accounts, DNS, servers and the container's state.
 * `main.ts` puts it on `node:http` and serves the built browser part.
 */
import { createAreaList, createWorkbenchServer, rule } from "@basis-app/workbench/server";
import type { OverviewNotice } from "@basis-app/workbench/server";
import { AREAS, GROUPS } from "../shared/areas.ts";
import type {
  AccountInput,
  ContainerView,
  ServersAnswer,
  SessionView,
  ZoneAnswer,
} from "../shared/types.ts";
import { Accounts, DOMAIN, InputError, viewOf } from "./accounts.ts";
import type { Config } from "./config.ts";
import { CcpError } from "./netcup/ccp.ts";
import type { SignIn } from "./signin.ts";
import type { StorageProblem } from "./storage.ts";

export type Handler = (request: Request) => Promise<Response>;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });

const fail = (status: number, error: string, detail?: string) =>
  json(detail ? { error, detail } : { error }, status);

/** Is the request on https (directly or behind a proxy that says so)? */
export const isSecure = (request: Request) =>
  new URL(request.url).protocol === "https:" ||
  request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() === "https";

async function body<T>(request: Request): Promise<T> {
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    throw new InputError("error.request");
  }
  const text = await request.text();
  if (text.length > 64 * 1024) throw new InputError("error.request");
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new InputError("error.request");
  }
}

export function createApp(options: {
  readonly config: Config;
  readonly accounts: Accounts;
  readonly signIn: SignIn;
  readonly version: string;
  /** DATA_DIR is set but cannot be used; the panel runs ephemeral. */
  readonly storageProblem?: StorageProblem | null;
}): Handler {
  const { config, accounts, signIn, version } = options;
  const storageProblem = options.storageProblem ?? null;
  const areas = createAreaList({ groups: [...GROUPS], areas: [...AREAS] });

  const overviewNotices = async (): Promise<OverviewNotice[]> => {
    const notices: OverviewNotice[] = [];
    if (!signIn.required) {
      notices.push({
        key: "container.open",
        level: "warn",
        area: "container",
        text: { key: "ccp.notice.open" },
        action: { label: { key: "ccp.notice.open.action" }, href: "/workbench/container" },
      });
    }
    if (storageProblem) {
      const owner = storageProblem.owner;
      notices.push({
        key: "container.data-dir",
        level: "bad",
        area: "container",
        text: {
          key:
            storageProblem.code === "EROFS"
              ? "ccp.notice.dataDir.readOnly"
              : owner && !owner.startsWith("0:")
                ? "ccp.notice.dataDir.owner"
                : "ccp.notice.dataDir",
          values: {
            dir: storageProblem.dir,
            user: storageProblem.user,
            owner: owner ?? "?",
            puid: owner?.split(":")[0] ?? "",
            pgid: owner?.split(":")[1] ?? "",
          },
        },
        action: { label: { key: "ccp.notice.open.action" }, href: "/workbench/container" },
      });
    } else if (!accounts.persistent) {
      notices.push({
        key: "container.ephemeral",
        level: "info",
        area: "container",
        text: { key: "ccp.notice.ephemeral" },
        action: { label: { key: "ccp.notice.ephemeral.action" }, href: "/workbench/container" },
      });
    }
    config.problems.forEach((problem, i) =>
      notices.push({
        key: `container.problem:${i}`,
        level: "warn",
        area: "container",
        text: { key: "ccp.notice.problem", values: { problem } },
      }),
    );
    return notices;
  };

  const workbench = createWorkbenchServer({
    areas,
    rights: {
      managedAreas: async (request) => (signIn.signedIn(request) ? null : false),
      actor: async () => "admin",
    },
    counters: { accounts: async () => accounts.list() },
    rules: [
      rule("*", "/api/netcup-accounts*", "netcup-accounts"),
      rule("*", "/api/dns*", "dns"),
      rule("*", "/api/servers*", "servers"),
      rule("GET", "/api/container", "container"),
    ],
    app: { name: "netcup-ccp", version, repository: "https://github.com/motom001/netcup-ccp" },
    overview: [
      { area: "container", notices: overviewNotices },
      {
        area: "netcup-accounts",
        notices: async () =>
          accounts.list().length === 0
            ? [
                {
                  key: "accounts.none",
                  level: "warn",
                  area: "netcup-accounts",
                  text: { key: "ccp.notice.noAccount" },
                  action: {
                    label: { key: "ccp.notice.noAccount.action" },
                    href: "/workbench/netcup-accounts/new",
                  },
                },
              ]
            : [],
        cards: async () => {
          const list = accounts.list();
          return [
            {
              id: "accounts",
              area: "netcup-accounts",
              title: { key: "ccp.card.accounts" },
              value: list.length,
              href: "/workbench/netcup-accounts",
            },
          ];
        },
      },
      {
        area: "dns",
        cards: async () => [
          {
            id: "domains",
            area: "dns",
            title: { key: "ccp.card.domains" },
            value: accounts
              .list()
              .reduce((n, a) => n + a.fixedDomains.length + a.domains.length, 0),
            href: "/workbench/dns",
          },
        ],
      },
    ],
  });

  const accountOr404 = (id: string) => {
    const account = accounts.get(decodeURIComponent(id));
    if (!account) throw new InputError("error.notFound");
    return account;
  };

  async function route(request: Request, path: string): Promise<Response> {
    const method = request.method;
    const parts = path.split("/").filter(Boolean).slice(1); // after "api"

    if (path === "/api/session") {
      if (method === "GET") {
        const view: SessionView = {
          loginRequired: signIn.required,
          signedIn: signIn.signedIn(request),
        };
        return json(view);
      }
      if (method === "POST") {
        const { password } = await body<{ password?: unknown }>(request);
        const cookie = await signIn.signIn(
          typeof password === "string" ? password.slice(0, 1024) : "",
          isSecure(request),
        );
        if (cookie === "busy") return fail(429, "error.busy");
        if (!cookie) return fail(401, "error.password");
        return json({ signedIn: true }, 200, { "set-cookie": cookie });
      }
      if (method === "DELETE") {
        return json({ signedIn: false }, 200, {
          "set-cookie": signIn.signOut(request, isSecure(request)),
        });
      }
      return fail(405, "error.method");
    }

    const own = await workbench.handle(request);
    if (own) return own;
    const refused = await workbench.guard(request);
    if (refused) return refused;

    switch (parts[0]) {
      case "netcup-accounts": {
        if (parts.length === 1 && method === "GET") return json(accounts.list().map(viewOf));
        if (parts.length === 1 && method === "POST") {
          return json(viewOf(await accounts.create(await body<AccountInput>(request))), 201);
        }
        if (parts.length === 2 && method === "PUT") {
          return json(viewOf(await accounts.update(parts[1]!, await body<AccountInput>(request))));
        }
        if (parts.length === 2 && method === "DELETE") {
          await accounts.remove(parts[1]!);
          return new Response(null, { status: 204 });
        }
        if (parts.length === 3 && parts[2] === "check" && method === "POST") {
          const account = accountOr404(parts[1]!);
          if (account.demo) return json({ ok: true });
          const client = accounts.ccp(account);
          if (!client) throw new InputError("error.keys");
          await client.check();
          return json({ ok: true });
        }
        break;
      }
      case "dns": {
        if (method !== "GET") break;
        const account = parts[1] ? accountOr404(parts[1]) : null;
        if (!account) break;
        const domains = [...account.fixedDomains, ...account.domains].sort();
        if (parts.length === 2) return json({ domains });
        if (parts.length === 3) {
          const domain = decodeURIComponent(parts[2]!).toLowerCase();
          if (!DOMAIN.test(domain) || !domains.includes(domain)) {
            throw new InputError("error.notFound");
          }
          if (account.demo) {
            const answer = account.demo.zones[domain];
            if (!answer) throw new InputError("error.notFound");
            return json(answer satisfies ZoneAnswer);
          }
          const client = accounts.ccp(account);
          if (!client) throw new InputError("error.keys");
          const [zone, records] = await Promise.all([client.zone(domain), client.records(domain)]);
          return json({ zone, records } satisfies ZoneAnswer);
        }
        break;
      }
      case "servers": {
        if (method !== "GET" || parts.length !== 2) break;
        const account = accountOr404(parts[1]!);
        const answer: ServersAnswer = account.demo
          ? { available: true, servers: account.demo.servers }
          : { available: false, servers: [] };
        return json(answer);
      }
      case "container": {
        if (method !== "GET" || parts.length !== 1) break;
        const list = accounts.list();
        const view: ContainerView = {
          version,
          dataDir: accounts.persistent ? config.dataDir : null,
          dataDirProblem: storageProblem,
          loginRequired: signIn.required,
          demo: config.demo,
          accountsFromEnv: list.filter((a) => a.source === "env").length,
          accountsStored: list.filter((a) => a.source === "stored").length,
        };
        return json(view);
      }
    }
    return fail(404, "error.notFound");
  }

  return async (request) => {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return fail(404, "error.notFound");
    // Changes only from the panel's own pages (besides SameSite=Strict on the cookie).
    if (request.method !== "GET" && request.method !== "HEAD") {
      const origin = request.headers.get("origin");
      const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
      if (origin && host && new URL(origin).host !== host) return fail(403, "error.origin");
    }
    try {
      return await route(request, url.pathname);
    } catch (error) {
      if (error instanceof InputError) {
        return fail(error.key === "error.notFound" ? 404 : 400, error.key);
      }
      if (error instanceof CcpError) return fail(502, "error.netcup", error.message);
      console.error(error);
      return fail(500, "error.internal");
    }
  };
}
