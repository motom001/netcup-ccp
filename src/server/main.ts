/**
 * Starts the panel: reads the environment (`config.ts`), serves the built browser part from
 * dist/web and the JSON API from `app.ts` on plain `node:http`.
 */
import { readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Accounts } from "./accounts.ts";
import { createApp, siteOwnerOf } from "./app.ts";
import { readConfig } from "./config.ts";
import { SignIn } from "./signin.ts";
import { DemoProbe } from "./sites/demo.ts";
import { SiteMonitor } from "./sites/monitor.ts";
import { NodeProbe } from "./sites/probe.ts";
import { checkDataDir, describeProblem } from "./storage.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const web = join(root, "dist", "web");
const version =
  process.env.APP_VERSION ||
  (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version;

const config = readConfig();
for (const problem of config.problems) console.warn(`Configuration: ${problem}`);

const storageProblem = config.dataDir ? await checkDataDir(config.dataDir) : null;
if (storageProblem) for (const line of describeProblem(storageProblem)) console.error(line);

const accounts = await Accounts.open({
  env: config.accounts,
  demo: config.demo,
  dataDir: storageProblem ? null : config.dataDir,
});
const signIn = new SignIn(config.adminPassword, Date.now, config.readToken);
const monitor = new SiteMonitor();
const probe = new NodeProbe();
const demoProbe = new DemoProbe();
const app = createApp({ config, accounts, signIn, version, storageProblem, monitor, probe });

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

const SECURITY: Record<string, string> = {
  "content-security-policy":
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
};

async function file(path: string): Promise<{ data: Buffer; type: string } | null> {
  const full = normalize(join(web, path));
  if (!full.startsWith(web + sep)) return null;
  try {
    if (!(await stat(full)).isFile()) return null;
    return { data: await readFile(full), type: TYPES[extname(full)] ?? "application/octet-stream" };
  } catch {
    return null;
  }
}

function toRequest(req: IncomingMessage): Request {
  const host = req.headers.host ?? "localhost";
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) for (const v of value) headers.append(name, v);
    else if (value !== undefined) headers.set(name, value);
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  return new Request(`http://${host}${req.url ?? "/"}`, {
    method: req.method ?? "GET",
    headers,
    ...(hasBody ? { body: req as unknown as ReadableStream, duplex: "half" as const } : {}),
  } as RequestInit);
}

async function send(res: ServerResponse, response: Response) {
  const headers: Record<string, string | string[]> = { ...SECURITY };
  response.headers.forEach((value, name) => {
    if (name !== "set-cookie") headers[name] = value;
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) headers["set-cookie"] = cookies;
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname.startsWith("/api/")) return await send(res, await app(toRequest(req)));
    if (url.pathname === "/health") return await send(res, new Response("ok"));
    if (url.pathname === "/") {
      return await send(
        res,
        new Response(null, { status: 302, headers: { location: "/workbench" } }),
      );
    }
    const asset = url.pathname.startsWith("/assets/") ? await file(url.pathname) : null;
    if (asset) {
      return await send(
        res,
        new Response(new Uint8Array(asset.data), {
          headers: {
            "content-type": asset.type,
            "cache-control": "public, max-age=31536000, immutable",
          },
        }),
      );
    }
    const other = url.pathname.startsWith("/workbench") ? null : await file(url.pathname);
    const page = other ?? (await file("/index.html"));
    if (!page)
      return await send(res, new Response("Not built: run npm run build.", { status: 503 }));
    return await send(
      res,
      new Response(new Uint8Array(page.data), {
        headers: { "content-type": page.type, "cache-control": "no-cache" },
      }),
    );
  } catch (error) {
    console.error(error);
    if (!res.headersSent) res.writeHead(500).end();
  }
});

server.listen(config.port, config.host, () => {
  console.log(`netcup-ccp ${version} on http://${config.host}:${config.port}`);
  console.log(
    `Accounts: ${accounts.list().length} · data: ${accounts.persistent ? config.dataDir : "none (ephemeral)"} · sign-in: ${signIn.required ? "on" : "OFF"} · read token: ${config.readToken ? "on" : "off"}`,
  );
});

// SCP sign-ins run out after 30 days without use: use each once a minute after start, then daily.
const keepAlive = () => void accounts.keepScpAlive();
setTimeout(keepAlive, 60_000).unref();
setInterval(keepAlive, 24 * 60 * 60_000).unref();

// Websites: checked in the background, one account after the other.
const watchSites = async () => {
  for (const account of accounts.list()) {
    const owner = siteOwnerOf(account, probe, demoProbe);
    if (owner.sites.length === 0) continue;
    await monitor
      .check(owner)
      .catch((error: unknown) =>
        console.error(`Website check of ${account.id}: ${(error as Error).message}`),
      );
  }
};
if (config.siteCheckMinutes) {
  setTimeout(() => void watchSites(), 5_000).unref();
  setInterval(() => void watchSites(), config.siteCheckMinutes * 60_000).unref();
}

const stop = () => server.close(() => process.exit(0));
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
