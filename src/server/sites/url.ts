/** Website addresses as the panel keeps them: http(s), no user or password, normalized. */

/** At most this many sites per account. */
export const MAX_SITES = 50;

const HOST =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

/** "example.org" → "https://example.org/"; `null` when it is no website address. */
export function siteUrl(input: string): string | null {
  const text = input.trim();
  if (text === "" || text.length > 300) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//iu.test(text) ? text : `https://${text}`);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    if (!HOST.test(url.hostname) && !/^\[?[0-9a-f.:]+\]?$/iu.test(url.hostname)) return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

/** Splits a list of addresses (comma, space or new line). */
export const splitSites = (value: string | null | undefined): string[] =>
  (value ?? "").split(/[\s,;]+/u).filter((s) => s !== "");
