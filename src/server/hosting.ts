/**
 * Web hosting without an API: links to the account's Plesk for web and mail, and an optional
 * sign-in with a Plesk login kept by the panel. netcup's own single sign-on from the CCP
 * (rsession_init.php with a session made by netcup) cannot be made here, so the panel posts the
 * login form of Plesk (login_up.php) instead.
 *
 * The password leaves the server only inside a one-time page: asked for with a POST by the signed-in
 * admin, valid for one minute, served once, not cached, sent straight on to Plesk.
 */
import { randomBytes } from "node:crypto";
import type { PleskKind } from "../shared/types.ts";

/** A hosting package: a Plesk account the same login can switch to. */
export interface PleskPackage {
  readonly name: string;
  /** Plesk's account id, as in netcup's auto-login link (/smb/account/switch/id/<id>). */
  readonly id: string;
}

export interface Plesk {
  readonly url: string | null;
  readonly packages: readonly PleskPackage[];
  readonly user: string | null;
  readonly password: string | null;
  readonly fixed: boolean;
}

export const PLESK_KINDS: readonly PleskKind[] = ["web", "mail"];

const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/u;

/** "host.example.net:8443" → "https://host.example.net:8443/"; only https, no user, no query. */
export function pleskUrl(input: string): string | null {
  const text = input.trim();
  if (text === "" || text.length > 300) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//iu.test(text) ? text : `https://${text}`);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    if (!HOST.test(url.hostname)) return null;
    return `${url.origin}/`;
  } catch {
    return null;
  }
}

/** At most this many packages per Plesk. */
export const MAX_PACKAGES = 20;

/**
 * "Web=12, Shop = 34" or lines "Name=ID" → packages; `null` when one is not "name=number".
 */
export function parsePackages(input: readonly unknown[]): PleskPackage[] | null {
  const packages: PleskPackage[] = [];
  for (const entry of input) {
    if (typeof entry !== "object" || entry === null) return null;
    const { name, id } = entry as { name?: unknown; id?: unknown };
    const n = typeof name === "string" ? name.trim() : "";
    const i = typeof id === "string" || typeof id === "number" ? String(id).trim() : "";
    if (n === "" || n.length > 60 || !/^\d{1,10}$/u.test(i)) return null;
    if (!packages.some((p) => p.id === i)) packages.push({ name: n, id: i });
  }
  return packages.length > MAX_PACKAGES ? null : packages;
}

/** Plesk's page after the login: switched to the package's account, or Plesk's start. */
export function afterLogin(kind: PleskKind, id: string | null): string | null {
  if (id === null) return null;
  const view = kind === "mail" ? "/smb/email-address/list" : "/smb/web/view";
  return `/smb/account/switch/id/${id}?returnUrl=${encodeURIComponent(view)}`;
}

/** Where Plesk takes its login form. */
export const loginAction = (url: string) => new URL("/login_up.php", url).href;

const escape = (s: string) => s.replace(/[&<>"']/gu, (c) => `&#${c.charCodeAt(0)};`);

interface Pending {
  readonly action: string;
  readonly user: string;
  readonly password: string;
  readonly redirect: string | null;
  readonly until: number;
}

/** One-time sign-in pages. */
export class PleskLogins {
  private readonly pending = new Map<string, Pending>();
  private readonly clock: () => number;
  static readonly VALID_MS = 60_000;

  constructor(clock: () => number = Date.now) {
    this.clock = clock;
  }

  /** A token for one sign-in at this Plesk. */
  issue(url: string, user: string, password: string, redirect: string | null = null): string {
    const now = this.clock();
    for (const [token, p] of this.pending) if (p.until <= now) this.pending.delete(token);
    if (this.pending.size > 100) this.pending.clear();
    const token = randomBytes(24).toString("base64url");
    this.pending.set(token, {
      action: loginAction(url),
      user,
      password,
      redirect,
      until: now + PleskLogins.VALID_MS,
    });
    return token;
  }

  /** The page that posts the login form to Plesk; `null` when the token is unknown, used or old. */
  page(token: string, texts: { readonly title: string; readonly button: string }): Response | null {
    const found = this.pending.get(token);
    this.pending.delete(token);
    if (!found || found.until <= this.clock()) return null;
    const nonce = randomBytes(16).toString("base64");
    const html = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>${escape(texts.title)}</title></head>
<body>
<form id="plesk" method="post" action="${escape(found.action)}">
<input type="hidden" name="login_name" value="${escape(found.user)}">
<input type="hidden" name="passwd" value="${escape(found.password)}">${
      found.redirect
        ? `\n<input type="hidden" name="success_redirect_url" value="${escape(found.redirect)}">`
        : ""
    }
<button type="submit">${escape(texts.button)}</button>
</form>
<script nonce="${nonce}">document.getElementById("plesk").submit();</script>
</body></html>`;
    return new Response(html, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; form-action ${new URL(found.action).origin}; base-uri 'none'; frame-ancestors 'none'`,
      },
    });
  }
}
