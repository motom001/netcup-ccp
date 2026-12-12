/**
 * DNS records: what the panel accepts, and what changes between the records at netcup and the
 * records the person wants. Used by the browser (checks while typing, preview) and by the server
 * (the same checks again, and the changes it sends to netcup).
 */
import type { DnsRecord } from "./types.ts";

/** The record types netcup's DNS takes. */
export const RECORD_TYPES = [
  "A",
  "AAAA",
  "CNAME",
  "MX",
  "TXT",
  "SRV",
  "CAA",
  "NS",
  "TLSA",
  "DS",
  "SSHFP",
  "SMIMEA",
  "OPENPGPKEY",
] as const;

export type RecordType = (typeof RECORD_TYPES)[number];

/** A record as the person wants it; without `id` it is new. */
export interface RecordInput {
  readonly id?: string;
  readonly hostname: string;
  readonly type: string;
  readonly priority: string;
  readonly destination: string;
}

export type RecordChange =
  | { readonly kind: "add"; readonly after: RecordInput }
  | { readonly kind: "change"; readonly before: DnsRecord; readonly after: RecordInput }
  | { readonly kind: "delete"; readonly before: DnsRecord };

/** Types that carry a priority. */
export const withPriority = (type: string) => type === "MX" || type === "SRV";

const LABEL = "[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?";
const HOST = new RegExp(`^(?:@|\\*|(?:\\*\\.)?${LABEL}(?:\\.${LABEL})*)$`, "iu");
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/u;

function isIpv6(value: string): boolean {
  if (!/^[0-9a-f:]+$/iu.test(value) || value.length < 2 || value.length > 39) return false;
  const halves = value.split("::");
  if (halves.length > 2) return false;
  const groups = halves.flatMap((h) => (h === "" ? [] : h.split(":")));
  if (groups.some((g) => g.length === 0 || g.length > 4)) return false;
  return halves.length === 2 ? groups.length < 8 : groups.length === 8;
}

/** The record without surrounding spaces, the type in capitals, priority only where it counts. */
export function normalise(record: RecordInput): RecordInput {
  const type = record.type.trim().toUpperCase();
  return {
    ...(record.id ? { id: record.id } : {}),
    hostname: record.hostname.trim().toLowerCase() || "@",
    type,
    priority: withPriority(type) ? record.priority.trim() : "",
    destination: record.destination.trim(),
  };
}

/** The first problem of a record as a text key, or `null`. */
export function recordProblem(raw: RecordInput): string | null {
  const r = normalise(raw);
  if (!(RECORD_TYPES as readonly string[]).includes(r.type)) return "dns.error.type";
  if (r.hostname.length > 253 || !HOST.test(r.hostname)) return "dns.error.hostname";
  if (r.destination === "" || r.destination.length > 4096) return "dns.error.destination";
  if (r.type === "A" && !IPV4.test(r.destination)) return "dns.error.ipv4";
  if (r.type === "AAAA" && !isIpv6(r.destination)) return "dns.error.ipv6";
  if (r.type === "CNAME" && r.hostname === "@") return "dns.error.cnameAtApex";
  if (withPriority(r.type) && !/^\d{1,5}$/u.test(r.priority)) return "dns.error.priority";
  if (withPriority(r.type) && Number(r.priority) > 65535) return "dns.error.priority";
  return null;
}

const same = (a: DnsRecord, b: RecordInput) =>
  a.hostname.toLowerCase() === b.hostname &&
  a.type.toUpperCase() === b.type &&
  a.destination === b.destination &&
  (withPriority(b.type) ? a.priority === b.priority : true);

/**
 * What changes when `wanted` (the whole list the person wants) replaces `current`. A record of
 * `current` that `wanted` no longer names by id is deleted; an id `wanted` names that `current`
 * does not know is an error (`null`), since netcup would refuse it.
 */
export function changesOf(
  current: readonly DnsRecord[],
  wanted: readonly RecordInput[],
): RecordChange[] | null {
  const byId = new Map(current.map((r) => [r.id, r]));
  const kept = new Set<string>();
  const changes: RecordChange[] = [];
  for (const raw of wanted) {
    const after = normalise(raw);
    if (after.id) {
      const before = byId.get(after.id);
      if (!before || kept.has(after.id)) return null;
      kept.add(after.id);
      if (!same(before, after)) changes.push({ kind: "change", before, after });
    } else {
      changes.push({ kind: "add", after });
    }
  }
  for (const before of current) {
    if (!kept.has(before.id)) changes.push({ kind: "delete", before });
  }
  return changes;
}

/** A short fingerprint of the records at netcup, so an apply notices changes since the preview. */
export function fingerprint(records: readonly DnsRecord[]): string {
  const text = JSON.stringify(
    [...records]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((r) => [r.id, r.hostname, r.type, r.priority, r.destination]),
  );
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0") + text.length.toString(16);
}
