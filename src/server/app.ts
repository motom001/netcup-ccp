/**
 * The panel's server as one Web `Request` → `Response` handler (like @basis-app, ADR 0001): the
 * Workbench's own routes, sign-in, customer accounts, DNS, servers and the container's state.
 * `main.ts` puts it on `node:http` and serves the built browser part.
 */
import { createHash } from "node:crypto";
import { createAreaList, createWorkbenchServer, rule } from "@basis-app/workbench/server";
import type { OverviewNotice } from "@basis-app/workbench/server";
import { AREAS, GROUPS } from "../shared/areas.ts";
import type {
  AccountInput,
  ContainerView,
  DnsPreview,
  ZoneStatus,
  MailCheck,
  SitesAnswer,
  HostingView,
  PleskInput,
  KeyCheckView,
  ServerAction,
  TaskView,
  ServersAnswer,
  SessionView,
  ZoneAnswer,
} from "../shared/types.ts";
import { Accounts, DOMAIN, InputError, viewOf, type Account } from "./accounts.ts";
import {
  changesOf,
  fingerprint,
  normalise,
  recordProblem,
  type RecordInput,
} from "../shared/dns.ts";
import { DemoDns, type DnsProvider } from "./netcup/dns.ts";
import { DemoLookup } from "./dnscheck/demo.ts";
import { mailCheck } from "./dnscheck/mail.ts";
import { PleskLogins, afterLogin } from "./hosting.ts";
import { DemoProbe } from "./sites/demo.ts";
import { SiteMonitor, type SiteOwner } from "./sites/monitor.ts";
import { NodeProbe, type Probe } from "./sites/probe.ts";
import { NodeLookup, type Lookup } from "./dnscheck/lookup.ts";
import { DEFAULT_RESOLVERS, zoneStatus, type LastChange } from "./dnscheck/status.ts";
import type { Config } from "./config.ts";
import { CcpError } from "./netcup/ccp.ts";
import { RateLimited } from "./netcup/limit.ts";
import { ScpError } from "./netcup/scp.ts";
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

const RECORD_FIELDS = ["hostname", "type", "priority", "destination"] as const;

/** The list the browser sent, checked for shape only; `recordProblem` checks the content. */
function recordsFrom(value: unknown): RecordInput[] {
  if (!Array.isArray(value) || value.length > 1000) throw new InputError("error.request");
  return value.map((item: unknown) => {
    const r = item as Record<string, unknown> | null;
    if (typeof r !== "object" || r === null) throw new InputError("error.request");
    for (const f of RECORD_FIELDS) {
      if (typeof r[f] !== "string") throw new InputError("error.request");
    }
    if (r.id !== undefined && (typeof r.id !== "string" || r.id === "")) {
      throw new InputError("error.request");
    }
    return {
      ...(typeof r.id === "string" ? { id: r.id } : {}),
      hostname: r.hostname as string,
      type: r.type as string,
      priority: r.priority as string,
      destination: r.destination as string,
    };
  });
}

/** Compares what the browser wants with the records at netcup right now. */
const SERVER_ACTIONS: readonly ServerAction[] = ["start", "shutdown", "poweroff", "reset"];

/** netcup is asked for a zone in the DNS status at most this often. */
const SEEN_MS = 20_000;

async function zoneOf(dns: DnsProvider, domain: string): Promise<ZoneAnswer> {
  const [zone, records] = await Promise.all([dns.zone(domain), dns.records(domain)]);
  return { zone, records };
}

async function planOf(dns: DnsProvider, domain: string, value: unknown) {
  const wanted = recordsFrom(value);
  const problems = wanted.flatMap((r, index) => {
    const key = recordProblem(r);
    return key ? [{ index, key }] : [];
  });
  const current = await dns.records(domain);
  const changes = changesOf(current, wanted);
  if (!changes) throw new InputError("dns.error.unknownRecord");
  if (changes.some((c) => c.kind !== "add" && c.before.immutable)) {
    throw new InputError("dns.error.immutable");
  }
  return { changes, problems, basis: fingerprint(current) };
}

/** What the site monitor needs of an account. */
export function siteOwnerOf(account: Account, probe: Probe, demoProbe: Probe): SiteOwner {
  return {
    id: account.id,
    sites: [...account.fixedSites, ...account.sites],
    probe: account.demo ? demoProbe : probe,
  };
}

export function createApp(options: {
  readonly config: Config;
  readonly accounts: Accounts;
  readonly signIn: SignIn;
  readonly version: string;
  /** DATA_DIR is set but cannot be used; the panel runs ephemeral. */
  readonly storageProblem?: StorageProblem | null;
  /** How DNS servers are asked for the DNS status; default plain DNS. */
  readonly lookup?: Lookup;
  /** Watches the websites; one is made when missing. */
  readonly monitor?: SiteMonitor;
  /** How websites are asked; default a plain request. */
  readonly probe?: Probe;
  readonly clock?: () => number;
}): Handler {
  const lookup = options.lookup ?? new NodeLookup();
  const clock = options.clock ?? Date.now;
  const resolvers = options.config.resolvers ?? DEFAULT_RESOLVERS;
  const monitor = options.monitor ?? new SiteMonitor(clock);
  const probe = options.probe ?? new NodeProbe();
  const demoProbe = new DemoProbe(clock);
  const pleskLogins = new PleskLogins(clock);
  /** What netcup said last per account and zone, so the DNS status does not ask it every time. */
  const seen = new Map<string, { at: number; answer: ZoneAnswer }>();
  /** The last change sent per account and zone, for the DNS status (in memory). */
  const lastChanges = new Map<
    string,
    LastChange & { readonly deleted: readonly { hostname: string; type: string }[] }
  >();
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
      rule("*", "/api/sites*", "checks"),
      rule("*", "/api/hosting*", "hosting"),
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
        area: "checks",
        notices: async () =>
          accounts.list().flatMap((account) =>
            monitor
              .results(siteOwner(account))
              .filter((r) => r.tone === "bad" || r.key === "sites.tls.expiring")
              .map((r): OverviewNotice => ({
                // Notice keys allow no URLs: a short hash of account and site.
                key: `${r.tone === "bad" ? "sites.bad" : "sites.expiring"}:${createHash("sha256")
                  .update(`${account.id} ${r.url}`)
                  .digest("hex")
                  .slice(0, 16)}`,
                level: r.tone === "bad" ? "bad" : "warn",
                area: "checks",
                text: {
                  key: r.tone === "bad" ? "sites.notice.bad" : "sites.notice.expiring",
                  values: { site: r.url, account: account.name, days: r.daysLeft ?? 0 },
                },
                action: {
                  label: { key: "sites.notice.action" },
                  href: "/workbench/checks/websites",
                },
              })),
          ),
        cards: async () => [
          {
            id: "sites",
            area: "checks",
            title: { key: "sites.card" },
            value: accounts.list().reduce((n, a) => n + a.fixedSites.length + a.sites.length, 0),
            href: "/workbench/checks/websites",
          },
        ],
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

  const siteOwner = (account: Account) => siteOwnerOf(account, probe, demoProbe);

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
        if (parts.length === 3 && parts[2] === "scp") {
          const account = accountOr404(parts[1]!);
          if (method === "POST") return json(await accounts.scpConnect(account));
          if (method === "GET") return json(await accounts.scpConnectState(account));
          if (method === "DELETE") {
            await accounts.scpDisconnect(account);
            return new Response(null, { status: 204 });
          }
        }
        if (parts.length === 3 && parts[2] === "check" && method === "POST") {
          const account = accountOr404(parts[1]!);
          if (account.demo)
            return json({ rest: null, ccp: true, requests: 0 } satisfies KeyCheckView);
          return json((await accounts.checkKeys(account)) satisfies KeyCheckView);
        }
        break;
      }
      case "hosting-login": {
        if (parts.length !== 2 || method !== "GET") break;
        const german = /^de\b/iu.test(request.headers.get("accept-language") ?? "");
        const page = pleskLogins.page(parts[1]!, {
          title: german ? "Anmeldung bei Plesk …" : "Signing in to Plesk …",
          button: german ? "Weiter zu Plesk" : "On to Plesk",
        });
        return (
          page ??
          new Response(
            german
              ? "Dieser Anmelde-Link ist abgelaufen oder schon benutzt. Bitte im Panel neu öffnen."
              : "This sign-in link has run out or was used already. Please open it again in the panel.",
            {
              status: 410,
              headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
            },
          )
        );
      }
      case "hosting": {
        const account = parts[1] ? accountOr404(parts[1]) : null;
        if (!account) break;
        const view = (of: Account): HostingView => ({
          plesks: of.plesks.map((p) => ({
            id: p.id,
            name: p.name,
            kind: p.kind,
            url: p.url,
            user: p.user,
            password: p.password !== null,
            switchId: p.switchId,
            fixed: p.fixed,
          })),
        });
        if (parts.length === 2 && method === "GET") return json(view(account));
        if (parts.length === 2 && method === "POST") {
          return json(
            view(await accounts.addPlesk(account.id, await body<PleskInput>(request))),
            201,
          );
        }
        const pleskId = parts[2] ? decodeURIComponent(parts[2]) : "";
        if (parts.length === 3 && method === "PUT") {
          const input = await body<PleskInput>(request);
          return json(view(await accounts.updatePlesk(account.id, pleskId, input)));
        }
        if (parts.length === 3 && method === "DELETE") {
          return json(view(await accounts.removePlesk(account.id, pleskId)));
        }
        if (parts.length === 4 && parts[3] === "login" && method === "POST") {
          const plesk = account.plesks.find((p) => p.id === pleskId);
          if (!plesk) throw new InputError("error.notFound");
          const { url, user, password, kind, switchId } = plesk;
          if (!user || !password) throw new InputError("error.pleskLogin");
          console.log(`Plesk sign-in ${account.id} ${plesk.id}`);
          const token = pleskLogins.issue(url, user, password, afterLogin(kind, switchId));
          return json({ path: `/api/hosting-login/${token}` });
        }
        break;
      }
      case "sites": {
        const account = parts[1] ? accountOr404(parts[1]) : null;
        if (!account) break;
        const answer = (owner: SiteOwner, of: Account): SitesAnswer => ({
          fixed: of.fixedSites,
          sites: of.sites,
          results: monitor.results(owner),
          everyMinutes: config.siteCheckMinutes,
        });
        if (parts.length === 2 && method === "GET") {
          const owner = siteOwner(account);
          // The first look at a fresh start asks right away instead of waiting for the timer.
          if (monitor.results(owner).length < owner.sites.length) await monitor.check(owner);
          return json(answer(owner, account));
        }
        if (parts.length === 2 && method === "PUT") {
          const { sites } = await body<{ sites?: unknown }>(request);
          if (!Array.isArray(sites)) throw new InputError("error.site");
          const changed = await accounts.setSites(account.id, sites as string[]);
          const owner = siteOwner(changed);
          await monitor.check(owner);
          return json(answer(owner, changed));
        }
        if (parts.length === 3 && parts[2] === "check" && method === "POST") {
          const owner = siteOwner(account);
          await monitor.check(owner);
          return json(answer(owner, account));
        }
        break;
      }
      case "dns": {
        const account = parts[1] ? accountOr404(parts[1]) : null;
        if (!account) break;
        const domains = account.demo
          ? [...account.fixedDomains, ...account.domains].sort()
          : await accounts.domainsOf(account);
        if (parts.length === 2 && method === "GET") return json({ domains });
        if (parts.length < 3) break;
        const domain = decodeURIComponent(parts[2]!).toLowerCase();
        if (!DOMAIN.test(domain) || !domains.includes(domain)) {
          throw new InputError("error.notFound");
        }
        const dns = accounts.dns(account);
        if (!dns) throw new InputError("error.keys");
        const cacheKey = `${account.id}/${domain}`;
        if (parts.length === 3 && method === "GET") {
          const answer = await zoneOf(dns, domain);
          seen.set(cacheKey, { at: clock(), answer });
          return json(answer);
        }
        if (parts.length === 4 && method === "GET" && parts[3] === "status") {
          // What netcup says is asked again at most every SEEN_MS; the DNS servers every time.
          const known = seen.get(cacheKey);
          const fresh =
            known && known.at > clock() - SEEN_MS ? known.answer : await zoneOf(dns, domain);
          if (fresh !== known?.answer) seen.set(cacheKey, { at: clock(), answer: fresh });
          const { zone, records } = fresh;
          const last = lastChanges.get(`${account.id}/${domain}`) ?? null;
          const demo = dns instanceof DemoDns ? dns : null;
          const status = await zoneStatus({
            lookup: demo
              ? new DemoLookup((d) => (demo.versionAt(d, 0) ? demo : null), clock)
              : lookup,
            domain,
            zone,
            records,
            resolvers,
            last,
            deleted: last?.deleted ?? [],
            clock,
          });
          return json(status satisfies ZoneStatus);
        }
        if (parts.length === 4 && method === "GET" && parts[3] === "mail") {
          const known = seen.get(cacheKey);
          const fresh =
            known && known.at > clock() - SEEN_MS ? known.answer : await zoneOf(dns, domain);
          if (fresh !== known?.answer) seen.set(cacheKey, { at: clock(), answer: fresh });
          const demo = dns instanceof DemoDns ? dns : null;
          const check = await mailCheck({
            lookup: demo
              ? new DemoLookup((d) => (demo.versionAt(d, 0) ? demo : null), clock)
              : lookup,
            resolver: resolvers[0]!.address,
            domain,
            // The REST API does not tell DNSSEC; only the CCP API (and the demo) do.
            dnssec: fresh.zone.api === "rest" ? null : fresh.zone.dnssec,
            clock,
          });
          return json(check satisfies MailCheck);
        }
        if (parts.length === 4 && method === "POST" && parts[3] === "preview") {
          const { records } = await body<{ records?: unknown }>(request);
          const plan = await planOf(dns, domain, records);
          return json({
            changes: plan.changes,
            problems: plan.problems,
            basis: plan.basis,
          } satisfies DnsPreview);
        }
        if (parts.length === 4 && method === "POST" && parts[3] === "apply") {
          const { records, basis } = await body<{ records?: unknown; basis?: unknown }>(request);
          const plan = await planOf(dns, domain, records);
          if (plan.basis !== basis) return fail(409, "dns.error.zoneChanged");
          if (plan.problems.length > 0) throw new InputError("dns.error.invalid");
          if (plan.changes.length === 0) throw new InputError("dns.error.nothing");
          console.log(`DNS ${account.id} ${domain}: ${plan.changes.map((c) => c.kind).join(", ")}`);
          seen.delete(`${account.id}/${domain}`);
          const after = await dns.update(domain, plan.changes);
          const setKey = (r: { hostname: string; type: string }) =>
            `${r.hostname.toLowerCase()} ${r.type.toUpperCase()}`;
          lastChanges.set(`${account.id}/${domain}`, {
            at: clock(),
            touched: new Set(
              plan.changes.flatMap((c) =>
                c.kind === "change"
                  ? [setKey(c.before), setKey(normalise(c.after))]
                  : c.kind === "add"
                    ? [setKey(normalise(c.after))]
                    : [setKey(c.before)],
              ),
            ),
            deleted: plan.changes.flatMap((c) =>
              c.kind === "delete" ? [{ hostname: c.before.hostname, type: c.before.type }] : [],
            ),
          });
          return json({ zone: await dns.zone(domain), records: after } satisfies ZoneAnswer);
        }
        break;
      }
      case "servers": {
        const account = parts[1] ? accountOr404(parts[1]) : null;
        if (!account) break;
        if (parts.length === 2 && method === "GET") {
          return json((await accounts.servers(account)) satisfies ServersAnswer);
        }
        // POST /api/servers/:account/:server/action {action}
        if (parts.length === 4 && method === "POST" && parts[3] === "action") {
          const { action } = await body<{ action?: unknown }>(request);
          if (typeof action !== "string" || !SERVER_ACTIONS.includes(action as ServerAction)) {
            throw new InputError("error.request");
          }
          console.log(`SCP ${account.id} server ${parts[2]}: ${action}`);
          const task = await accounts.serverAction(account, parts[2]!, action as ServerAction);
          return json({ task });
        }
        // GET /api/servers/:account/tasks/:uuid
        if (parts.length === 4 && method === "GET" && parts[2] === "tasks") {
          return json((await accounts.serverTask(account, parts[3]!)) satisfies TaskView);
        }
        break;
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
    // A bearer token is only ever the read token, and only for reading (READ_TOKEN).
    const bearer = signIn.readAccess(request);
    if (bearer === "wrong") return fail(401, "error.token");
    if (bearer === "refused") return fail(403, "error.tokenReadOnly");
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
      if (error instanceof RateLimited) {
        return json(
          {
            error: "error.rateLimited",
            detail: error.message,
            own: error.own,
            seconds: error.seconds,
          },
          429,
        );
      }
      if (error instanceof ScpError) {
        const status =
          error.key === "error.notFound" ? 404 : error.key === "scp.error.expired" ? 409 : 502;
        return fail(status, error.key, error.message);
      }
      if (error instanceof CcpError) return fail(502, "error.netcup", error.message);
      console.error(error);
      return fail(500, "error.internal");
    }
  };
}
