/**
 * Settings of the container, all from the environment. Every secret may also come from a file
 * (`<NAME>_FILE`, e.g. Docker or Podman secrets), so it does not show in `docker inspect`.
 *
 *   PORT                    default 8080
 *   HOST                    default 0.0.0.0
 *   DATA_DIR                where accounts and domains set in the panel are kept; without it
 *                           nothing is written and the container stays ephemeral
 *   ADMIN_PASSWORD          sign-in for the panel (one admin); without it the panel is open
 *   READ_TOKEN              lets another program read with `Authorization: Bearer` (at least 24
 *                           characters): accounts, domains, zones, servers and websites, nothing else
 *   NETCUP_DEMO             "true" adds two made-up accounts with made-up data
 *   SITE_CHECK_MINUTES      minutes between website checks (default 15, 0 = only on demand)
 *   DNS_RESOLVERS           public resolvers the DNS status asks, "Name=address,…" (default Google,
 *                           Cloudflare, Quad9, OpenDNS)
 *
 * One customer account:
 *   NETCUP_API_KEY            key of netcup's REST API (64 characters; domains on CloudDNS)
 *   NETCUP_CUSTOMER_NUMBER, NETCUP_LEGACY_API_KEY, NETCUP_API_PASSWORD
 *                             keys of the older CCP API, for domains not on CloudDNS yet; a shorter
 *                             NETCUP_API_KEY next to NETCUP_API_PASSWORD counts as legacy key too
 *   NETCUP_DOMAINS, NETCUP_NAME, NETCUP_SCP_REFRESH_TOKEN
 *   NETCUP_WEB_PLESK_URL, _USER, _PASSWORD, _NAME, _SWITCH_ID (and MAIL_ for the mail Plesk):
 *                             a Plesk of the web hosting and its login; more as
 *                             NETCUP_WEB_PLESK_2_URL … up to _9_
 *   NETCUP_SITES              websites to watch (addresses or host names, https:// by default)
 *
 * Several customer accounts: NETCUP_ACCOUNTS=private,family, then per account the same names
 * with its id in the middle, e.g. NETCUP_PRIVATE_CUSTOMER_NUMBER, NETCUP_FAMILY_API_KEY.
 */
import { readFileSync } from "node:fs";
import { isRestKey } from "./netcup/rest.ts";
import { READ_TOKEN_MIN } from "./signin.ts";
import { MAX_SITES, siteUrl, splitSites } from "./sites/url.ts";
import { PLESK_KINDS, pleskUrl, switchIdOf } from "./hosting.ts";
import type { PleskKind } from "../shared/types.ts";

export interface EnvPlesk {
  readonly id: string;
  readonly name: string;
  readonly kind: PleskKind;
  readonly url: string;
  readonly user: string | null;
  readonly password: string | null;
  readonly switchId: string | null;
}

export interface EnvAccount {
  readonly id: string;
  readonly name: string;
  /** "" without the CCP API. */
  readonly customerNumber: string;
  readonly restApiKey: string | null;
  /** CCP API (legacy). */
  readonly apiKey: string | null;
  readonly apiPassword: string | null;
  readonly domains: readonly string[];
  readonly scpRefreshToken: string | null;
  readonly sites: readonly string[];
  readonly plesks: readonly EnvPlesk[];
}

export interface Config {
  readonly port: number;
  readonly host: string;
  readonly dataDir: string | null;
  readonly adminPassword: string | null;
  /** Token for reading by other programs (CustosHome), or null. */
  readonly readToken: string | null;
  readonly demo: boolean;
  readonly accounts: readonly EnvAccount[];
  /** `null` = the default resolvers. */
  readonly resolvers: readonly { readonly name: string; readonly address: string }[] | null;
  /** Minutes between website checks; `null` = only on demand. */
  readonly siteCheckMinutes: number | null;
  /** Problems found while reading the environment, shown on the overview and in the log. */
  readonly problems: readonly string[];
}

type Env = Readonly<Record<string, string | undefined>>;

/** A value, or the content of the file `<name>_FILE` names. Empty counts as missing. */
export function secret(env: Env, name: string, read = (p: string) => readFileSync(p, "utf8")) {
  const direct = env[name]?.trim();
  if (direct) return direct;
  const file = env[`${name}_FILE`]?.trim();
  if (!file) return null;
  const value = read(file).trim();
  return value === "" ? null : value;
}

/** Account ids: lower case letters, digits and "-", at most 32 characters. */
export const ACCOUNT_ID = /^[a-z0-9][a-z0-9-]{0,31}$/u;

export const splitList = (value: string | null | undefined): string[] =>
  (value ?? "")
    .split(/[\s,;]+/u)
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s !== "");

function sitesOf(list: readonly string[], name: string, problems: string[]): string[] {
  const sites: string[] = [];
  for (const entry of list) {
    const url = siteUrl(entry);
    if (url) sites.push(url);
    else problems.push(`${name}: "${entry}" is not a website address.`);
  }
  if (sites.length > MAX_SITES) problems.push(`${name}: only the first ${MAX_SITES} are watched.`);
  return [...new Set(sites)].slice(0, MAX_SITES);
}

function envAccount(env: Env, id: string, prefix: string, problems: string[]): EnvAccount | null {
  const get = (part: string) => {
    try {
      return secret(env, `${prefix}${part}`);
    } catch (error) {
      problems.push(`${prefix}${part}_FILE: ${(error as Error).message}`);
      return null;
    }
  };
  const customerNumber = get("CUSTOMER_NUMBER") ?? "";
  const key = get("API_KEY");
  const apiPassword = get("API_PASSWORD");
  let restApiKey: string | null = null;
  let apiKey = get("LEGACY_API_KEY");
  if (key && !apiKey && apiPassword && !isRestKey(key)) apiKey = key;
  else restApiKey = key;
  if (!restApiKey && !apiKey) {
    problems.push(`${prefix}API_KEY is missing; account "${id}" is left out.`);
    return null;
  }
  if ((apiKey === null) !== (apiPassword === null)) {
    problems.push(`${prefix}LEGACY_API_KEY and ${prefix}API_PASSWORD belong together.`);
  }
  if (apiKey && !customerNumber) {
    problems.push(`${prefix}CUSTOMER_NUMBER is missing; the legacy keys of "${id}" are not used.`);
  }
  return {
    id,
    name: get("NAME") ?? id,
    customerNumber,
    restApiKey,
    apiKey,
    apiPassword,
    domains: splitList(get("DOMAINS")),
    scpRefreshToken: get("SCP_REFRESH_TOKEN"),
    sites: sitesOf(splitSites(get("SITES")), `${prefix}SITES`, problems),
    plesks: PLESK_KINDS.flatMap((kind) =>
      [1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((n): EnvPlesk[] => {
        const name = `${kind.toUpperCase()}_PLESK_${n > 1 ? `${n}_` : ""}`;
        const given = get(`${name}URL`);
        if (!given) return [];
        const url = pleskUrl(given);
        if (!url) {
          problems.push(`${prefix}${name}URL is not an https address of a host.`);
          return [];
        }
        const switchId = switchIdOf(get(`${name}SWITCH_ID`));
        if (switchId === undefined) problems.push(`${prefix}${name}SWITCH_ID is not a number.`);
        const label = kind === "web" ? "Web-Plesk" : "Mail-Plesk";
        return [
          {
            id: `env-${kind}-${n}`,
            name: get(`${name}NAME`) ?? (n > 1 ? `${label} ${n}` : label),
            kind,
            url,
            user: get(`${name}USER`),
            password: get(`${name}PASSWORD`),
            switchId: switchId ?? null,
          },
        ];
      }),
    ),
  };
}

export function readConfig(env: Env = process.env): Config {
  const problems: string[] = [];
  const accounts: EnvAccount[] = [];
  const ids = splitList(env.NETCUP_ACCOUNTS);
  if (ids.length > 0) {
    for (const id of new Set(ids)) {
      if (!ACCOUNT_ID.test(id)) {
        problems.push(`NETCUP_ACCOUNTS: "${id}" is not a valid id (a-z, 0-9, "-").`);
        continue;
      }
      const prefix = `NETCUP_${id.toUpperCase().replaceAll("-", "_")}_`;
      const account = envAccount(env, id, prefix, problems);
      if (account) accounts.push(account);
    }
  } else if (
    ["CUSTOMER_NUMBER", "API_KEY", "LEGACY_API_KEY"].some(
      (n) => env[`NETCUP_${n}`] || env[`NETCUP_${n}_FILE`],
    )
  ) {
    const account = envAccount(env, "default", "NETCUP_", problems);
    if (account) accounts.push(account);
  }

  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push("PORT is not a port.");

  let adminPassword: string | null = null;
  try {
    adminPassword = secret(env, "ADMIN_PASSWORD");
  } catch (error) {
    problems.push(`ADMIN_PASSWORD_FILE: ${(error as Error).message}`);
  }

  let readToken: string | null = null;
  try {
    readToken = secret(env, "READ_TOKEN");
  } catch (error) {
    problems.push(`READ_TOKEN_FILE: ${(error as Error).message}`);
  }
  if (readToken && readToken.length < READ_TOKEN_MIN) {
    problems.push(`READ_TOKEN is shorter than ${READ_TOKEN_MIN} characters and is not used.`);
    readToken = null;
  }

  let resolvers: { name: string; address: string }[] | null = null;
  if (env.DNS_RESOLVERS?.trim()) {
    resolvers = [];
    for (const part of env.DNS_RESOLVERS.split(/[,;\s]+/u).filter(Boolean)) {
      const [name, address] = part.includes("=") ? part.split("=", 2) : [part, part];
      if (name && address && /^[0-9a-f.:]+$/iu.test(address)) resolvers.push({ name, address });
      else problems.push(`DNS_RESOLVERS: "${part}" is not "Name=address".`);
    }
  }

  const minutes = Number(env.SITE_CHECK_MINUTES?.trim() || 15);
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) {
    problems.push("SITE_CHECK_MINUTES is not a number of minutes (0 to 1440).");
  }
  const siteCheckMinutes =
    Number.isInteger(minutes) && minutes >= 0 && minutes <= 1440 ? minutes || null : 15;

  return {
    resolvers,
    siteCheckMinutes,
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 8080,
    host: env.HOST?.trim() || "0.0.0.0",
    dataDir: env.DATA_DIR?.trim() || null,
    adminPassword,
    readToken,
    demo: /^(1|true|yes|on)$/iu.test(env.NETCUP_DEMO ?? ""),
    accounts,
    problems,
  };
}
