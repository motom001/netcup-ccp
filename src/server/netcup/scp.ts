/**
 * netcup's Server Control Panel (SCP) REST API, https://www.servercontrolpanel.de/scp-core
 * (OpenAPI at /api/v1/openapi).
 *
 * Sign-in is OpenID Connect at netcup's Keycloak (realm and public client "scp"): the panel starts
 * a device authorization, the person confirms the code at netcup, and the panel gets an offline
 * refresh token. It stays valid while it is used at least every 30 days; access tokens last five
 * minutes. Keycloak may hand out a new refresh token on each refresh, so the newest is passed on.
 */
import type { ServerAction, ServerView, TaskView } from "../../shared/types.ts";
import type { Fetch } from "./ccp.ts";
import { CcpError } from "./errors.ts";

export const SCP_HOST = "https://www.servercontrolpanel.de";
const OIDC = "/realms/scp/protocol/openid-connect";
const API = "/scp-core/api/v1";
const CLIENT_ID = "scp";
const SCOPE = "offline_access openid";
const TIMEOUT_MS = 20_000;
/** How long the server list is trusted. */
const LIST_MS = 20_000;

/** The SCP refused; `key` is a text key for the person. */
export class ScpError extends CcpError {
  readonly key: string;
  constructor(key: string, message: string, status = 0) {
    super(message, status);
    this.name = "ScpError";
    this.key = key;
  }
}

export interface DeviceStart {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete: string | null;
  /** Seconds the code is valid. */
  readonly expiresIn: number;
  /** Seconds to wait between polls. */
  readonly interval: number;
}

export type DevicePoll =
  | { readonly state: "pending" | "slow-down" | "expired" | "denied" }
  | { readonly state: "connected"; readonly refreshToken: string };

/** The PATCH for an action: OFF without option is an ACPI shutdown; RESET is a hard restart. */
export const ACTIONS: Record<ServerAction, { state: "ON" | "OFF"; option: string | null }> = {
  start: { state: "ON", option: null },
  shutdown: { state: "OFF", option: null },
  poweroff: { state: "OFF", option: "POWEROFF" },
  reset: { state: "ON", option: "RESET" },
};

const form = (values: Record<string, string>) => new URLSearchParams(values).toString();

async function post(
  fetch: Fetch,
  host: string,
  path: string,
  values: Record<string, string>,
): Promise<{ status: number; data: Record<string, unknown> }> {
  let response: Response;
  try {
    response = await fetch(`${host}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: form(values),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new ScpError("scp.error.unreachable", `SCP not reachable: ${(error as Error).message}`);
  }
  const data = ((await response.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  return { status: response.status, data };
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown, fallback = 0) =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;

/** Starting and finishing the device sign-in. */
export class ScpDeviceFlow {
  private readonly fetch: Fetch;
  private readonly host: string;

  constructor(options: { readonly fetch?: Fetch; readonly host?: string } = {}) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.host = options.host ?? SCP_HOST;
  }

  async start(): Promise<DeviceStart> {
    const { status, data } = await post(this.fetch, this.host, `${OIDC}/auth/device`, {
      client_id: CLIENT_ID,
      scope: SCOPE,
    });
    if (status !== 200 || !str(data.device_code)) {
      throw new ScpError(
        "scp.error.device",
        `SCP refused the device sign-in: ${str(data.error_description) || str(data.error) || status}`,
        status,
      );
    }
    return {
      deviceCode: str(data.device_code),
      userCode: str(data.user_code),
      verificationUri: str(data.verification_uri),
      verificationUriComplete: str(data.verification_uri_complete) || null,
      expiresIn: num(data.expires_in, 600),
      interval: Math.max(1, num(data.interval, 5)),
    };
  }

  async poll(deviceCode: string): Promise<DevicePoll> {
    const { status, data } = await post(this.fetch, this.host, `${OIDC}/token`, {
      client_id: CLIENT_ID,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: deviceCode,
    });
    if (status === 200 && str(data.refresh_token)) {
      return { state: "connected", refreshToken: str(data.refresh_token) };
    }
    switch (str(data.error)) {
      case "authorization_pending":
        return { state: "pending" };
      case "slow_down":
        return { state: "slow-down" };
      case "access_denied":
        return { state: "denied" };
      case "expired_token":
      case "invalid_grant":
        return { state: "expired" };
      default:
        throw new ScpError(
          "scp.error.device",
          `SCP sign-in failed: ${str(data.error_description) || str(data.error) || status}`,
          status,
        );
    }
  }

  /** Ends the offline session at netcup (best effort). */
  async revoke(refreshToken: string): Promise<void> {
    await post(this.fetch, this.host, `${OIDC}/revoke`, {
      client_id: CLIENT_ID,
      token: refreshToken,
      token_type_hint: "refresh_token",
    }).catch(() => undefined);
  }
}

interface ScpServer {
  readonly id: number;
  readonly name?: string;
  readonly hostname?: string | null;
  readonly nickname?: string | null;
  readonly disabled?: boolean;
  readonly template?: { readonly name?: string } | null;
  readonly site?: { readonly city?: string } | null;
  readonly ipv4Addresses?: readonly { readonly ip?: string }[] | null;
  readonly ipv6Addresses?:
    | readonly {
        readonly networkPrefix?: string;
        readonly networkPrefixLength?: number;
      }[]
    | null;
  readonly maxCpuCount?: number;
  readonly rescueSystemActive?: boolean;
  readonly serverLiveInfo?: {
    readonly state?: string;
    readonly uptimeInSeconds?: number;
    readonly cpuCount?: number;
    readonly maxServerMemoryInMiB?: number;
    readonly currentServerMemoryInMiB?: number;
    readonly disks?: readonly { readonly capacityInMiB?: number }[];
    readonly interfaces?: readonly { readonly trafficThrottled?: boolean }[];
  } | null;
}

/** The SCP's server as the panel shows it. */
export function serverView(s: ScpServer): ServerView {
  const live = s.serverLiveInfo ?? null;
  const raw = live?.state ?? "";
  const state: ServerView["state"] =
    raw === "RUNNING" ? "running" : raw === "SHUTOFF" || raw === "SHUTDOWN" ? "stopped" : "unknown";
  const mib = (live?.disks ?? []).reduce((sum, d) => sum + num(d.capacityInMiB), 0);
  return {
    id: String(s.id),
    name: s.name ?? String(s.id),
    nickname: s.nickname ?? "",
    hostname: s.hostname ?? "",
    state,
    stateRaw: raw,
    product: s.template?.name ?? "",
    location: s.site?.city ?? "",
    ipv4: (s.ipv4Addresses ?? []).map((a) => a.ip ?? "").filter(Boolean),
    ipv6: (s.ipv6Addresses ?? [])
      .map((a) => (a.networkPrefix ? `${a.networkPrefix}/${a.networkPrefixLength ?? 64}` : ""))
      .filter(Boolean),
    cores: num(live?.cpuCount, num(s.maxCpuCount)),
    memoryGiB: Math.round(num(live?.maxServerMemoryInMiB) / 1024),
    diskGiB: Math.round(mib / 1024),
    uptimeSeconds: live?.uptimeInSeconds ?? null,
    rescue: s.rescueSystemActive === true,
    disabled: s.disabled === true,
    throttled: (live?.interfaces ?? []).some((i) => i.trafficThrottled === true),
  };
}

/** One customer account's SCP access. */
export class ScpClient {
  private refreshToken: string;
  private access: { token: string; until: number } | null = null;
  private refreshing: Promise<string> | null = null;
  private list: { at: number; servers: Promise<ServerView[]> } | null = null;
  private readonly fetch: Fetch;
  private readonly host: string;
  private readonly clock: () => number;
  private readonly onToken: (token: string) => void;

  constructor(
    refreshToken: string,
    options: {
      readonly fetch?: Fetch;
      readonly host?: string;
      readonly clock?: () => number;
      /** A new refresh token came: keep it instead of the old one. */
      readonly onToken?: (token: string) => void;
    } = {},
  ) {
    this.refreshToken = refreshToken.trim();
    this.fetch = options.fetch ?? globalThis.fetch;
    this.host = options.host ?? SCP_HOST;
    this.clock = options.clock ?? Date.now;
    this.onToken = options.onToken ?? (() => undefined);
  }

  /** A fresh access token; also keeps the offline session alive. */
  async accessToken(force = false): Promise<string> {
    if (!force && this.access && this.access.until > this.clock()) return this.access.token;
    this.refreshing ??= (async () => {
      try {
        const { status, data } = await post(this.fetch, this.host, `${OIDC}/token`, {
          client_id: CLIENT_ID,
          grant_type: "refresh_token",
          refresh_token: this.refreshToken,
        });
        const token = str(data.access_token);
        if (status !== 200 || !token) {
          throw new ScpError(
            status === 400 || status === 401 ? "scp.error.expired" : "scp.error.token",
            `SCP sign-in no longer valid: ${str(data.error_description) || str(data.error) || status}`,
            status,
          );
        }
        const next = str(data.refresh_token);
        if (next && next !== this.refreshToken) {
          this.refreshToken = next;
          this.onToken(next);
        }
        const seconds = Math.max(30, num(data.expires_in, 300));
        this.access = { token, until: this.clock() + (seconds - 20) * 1000 };
        return token;
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const send = async (token: string) => {
      try {
        return await this.fetch(`${this.host}${API}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
            ...(body === undefined ? {} : { "Content-Type": "application/merge-patch+json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        throw new ScpError(
          "scp.error.unreachable",
          `SCP not reachable: ${(error as Error).message}`,
        );
      }
    };
    let response = await send(await this.accessToken());
    if (response.status === 401) response = await send(await this.accessToken(true));
    const data = (await response.json().catch(() => null)) as unknown;
    if (!response.ok) {
      const d = (data ?? {}) as { message?: string; code?: string };
      throw new ScpError(
        response.status === 429 ? "scp.error.rate" : "scp.error.api",
        `SCP answered ${response.status}${d.message ? `: ${d.message}` : ""}`,
        response.status,
      );
    }
    return data as T;
  }

  /** Every server with its live state (kept a few seconds). */
  servers(fresh = false): Promise<ServerView[]> {
    const now = this.clock();
    if (!fresh && this.list && this.list.at > now - LIST_MS) return this.list.servers;
    const servers = (async () => {
      const list = await this.call<ScpServer[]>("GET", "/servers?limit=500");
      const views: ServerView[] = [];
      // A few at a time, to go easy on the SCP.
      for (let i = 0; i < list.length; i += 4) {
        const part = await Promise.all(
          list
            .slice(i, i + 4)
            .map((s) => this.call<ScpServer>("GET", `/servers/${s.id}?loadServerLiveInfo=true`)),
        );
        views.push(...part.map(serverView));
      }
      return views;
    })();
    servers.catch(() => (this.list = null));
    this.list = { at: now, servers };
    return servers;
  }

  /** Starts an action; answers the task to follow, or `null` when it is done at once. */
  async act(serverId: string, action: ServerAction): Promise<TaskView | null> {
    if (!/^\d{1,10}$/u.test(serverId)) throw new ScpError("error.notFound", "no such server", 404);
    const { state, option } = ACTIONS[action];
    const query = option ? `?stateOption=${option}` : "";
    const answer = await this.call<Record<string, unknown> | null>(
      "PATCH",
      `/servers/${serverId}${query}`,
      { state },
    );
    this.list = null;
    return answer && typeof answer.uuid === "string" ? taskView(answer) : null;
  }

  async task(uuid: string): Promise<TaskView> {
    if (!/^[0-9a-f-]{8,64}$/iu.test(uuid))
      throw new ScpError("error.notFound", "no such task", 404);
    const task = taskView(await this.call<Record<string, unknown>>("GET", `/tasks/${uuid}`));
    if (task.done) this.list = null;
    return task;
  }
}

export function taskView(t: Record<string, unknown>): TaskView {
  const state = str(t.state);
  const error = (t.responseError ?? null) as { message?: string } | null;
  return {
    uuid: str(t.uuid),
    state,
    done: ["FINISHED", "ERROR", "CANCELED"].includes(state),
    failed: state === "ERROR" || state === "CANCELED",
    message: str(t.message) || error?.message || null,
  };
}
