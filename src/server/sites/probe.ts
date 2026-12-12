/**
 * Asking a website: one GET, no redirects followed, with the certificate it shows. Certificates the
 * panel would not trust are still read, so their problem can be named.
 */
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { checkServerIdentity, type PeerCertificate, type TLSSocket } from "node:tls";
import type { SiteResult, SiteTls } from "../../shared/types.ts";

export interface SiteProbe {
  readonly status: number | null;
  readonly ms: number | null;
  readonly redirect: string | null;
  /** Why there was no answer (e.g. "ECONNREFUSED", "timeout"). */
  readonly error: string | null;
  readonly tls: SiteTls | null;
}

export interface Probe {
  probe(url: string): Promise<SiteProbe>;
}

/** Days a certificate has left before the panel warns. */
export const WARN_DAYS = 14;

const DAY = 24 * 60 * 60_000;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

function tlsOf(socket: TLSSocket, host: string): SiteTls | null {
  const cert: PeerCertificate = socket.getPeerCertificate();
  if (!cert || !cert.valid_to) return null;
  const authError = socket.authorizationError as unknown;
  const identity = checkServerIdentity(host, cert);
  return {
    validTo: new Date(cert.valid_to).toISOString(),
    issuer: first(cert.issuer?.O) ?? first(cert.issuer?.CN) ?? "",
    problem: authError
      ? String((authError as { code?: string }).code ?? authError)
      : identity
        ? ((identity as NodeJS.ErrnoException).code ?? "ERR_TLS_CERT_ALTNAME_INVALID")
        : null,
  };
}

export class NodeProbe implements Probe {
  private readonly timeout: number;

  constructor(options: { readonly timeoutMs?: number } = {}) {
    this.timeout = options.timeoutMs ?? 10_000;
  }

  probe(url: string): Promise<SiteProbe> {
    const target = new URL(url);
    const secure = target.protocol === "https:";
    const started = performance.now();
    return new Promise((resolve) => {
      const request = (secure ? httpsRequest : httpRequest)(
        target,
        {
          method: "GET",
          agent: false,
          timeout: this.timeout,
          rejectUnauthorized: false,
          headers: { "user-agent": "netcup-ccp site check", accept: "*/*" },
        },
        (response) => {
          const ms = Math.round(performance.now() - started);
          const tls = secure ? tlsOf(response.socket as TLSSocket, target.hostname) : null;
          resolve({
            status: response.statusCode ?? null,
            ms,
            redirect: response.headers.location ?? null,
            error: null,
            tls,
          });
          response.destroy();
        },
      );
      request.on("timeout", () =>
        request.destroy(Object.assign(new Error("timeout"), { code: "timeout" })),
      );
      request.on("error", (error: NodeJS.ErrnoException) =>
        resolve({
          status: null,
          ms: null,
          redirect: null,
          error: error.code ?? error.message,
          tls: null,
        }),
      );
      request.end();
    });
  }
}

/** The verdict on one answer, worst first. */
export function verdict(
  url: string,
  probe: SiteProbe,
  now: number,
): Omit<SiteResult, "checkedAt" | "since" | "url"> {
  const daysLeft = probe.tls ? Math.floor((Date.parse(probe.tls.validTo) - now) / DAY) : null;
  const base = { ...probe, daysLeft };
  if (probe.error !== null) {
    return { ...base, tone: "bad", key: "sites.down", values: { error: probe.error } };
  }
  if (probe.status !== null && probe.status >= 500) {
    return { ...base, tone: "bad", key: "sites.serverError", values: { status: probe.status } };
  }
  if (daysLeft !== null && daysLeft < 0) {
    return { ...base, tone: "bad", key: "sites.tls.expired", values: {} };
  }
  if (probe.tls?.problem) {
    return {
      ...base,
      tone: "bad",
      key: "sites.tls.untrusted",
      values: { problem: probe.tls.problem },
    };
  }
  if (daysLeft !== null && daysLeft < WARN_DAYS) {
    return { ...base, tone: "warn", key: "sites.tls.expiring", values: { days: daysLeft } };
  }
  if (probe.status !== null && probe.status >= 400) {
    return { ...base, tone: "warn", key: "sites.clientError", values: { status: probe.status } };
  }
  if (new URL(url).protocol === "http:") {
    return { ...base, tone: "warn", key: "sites.noTls", values: {} };
  }
  return { ...base, tone: "good", key: "sites.ok", values: {} };
}
