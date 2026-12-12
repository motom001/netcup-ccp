/**
 * Is a domain set up for mail? MX, SPF, DKIM and DMARC as a public resolver answers them, plus
 * DNSSEC as netcup reports it. Each finding has a tone and a text key with values for the panel.
 */
import type { MailCheck, MailFinding } from "../../shared/types.ts";
import type { Answer, Lookup } from "./lookup.ts";

/** DKIM selectors tried when none are set (Plesk uses "default"; the others are common ones). */
export const DKIM_SELECTORS = [
  "default",
  "mail",
  "dkim",
  "selector1",
  "selector2",
  "google",
  "k1",
  "s1",
  "s2",
] as const;

/** SPF mechanisms that cost a DNS lookup; more than ten break SPF (RFC 7208, 4.6.4). */
const SPF_LOOKUPS = /^[+?~-]?(include|a|mx|ptr|exists|redirect)\b/iu;

const values = (a: Answer) => (a.ok ? a.values : []);

function mx(answer: Answer): MailFinding {
  if (!answer.ok) return { check: "mx", tone: "muted", key: "mail.noAnswer", values: [] };
  const list = [...answer.values].sort((a, b) => Number(a.split(" ")[0]) - Number(b.split(" ")[0]));
  if (list.length === 0) return { check: "mx", tone: "bad", key: "mail.mx.none", values: [] };
  if (list.length === 1 && /^0 \.?$/u.test(list[0]!.trim())) {
    return { check: "mx", tone: "info", key: "mail.mx.null", values: list };
  }
  return { check: "mx", tone: "good", key: "mail.mx.ok", values: list };
}

function spf(answer: Answer): MailFinding {
  if (!answer.ok) return { check: "spf", tone: "muted", key: "mail.noAnswer", values: [] };
  const records = values(answer).filter((v) => /^v=spf1(\s|$)/iu.test(v.trim()));
  if (records.length === 0) return { check: "spf", tone: "warn", key: "mail.spf.none", values: [] };
  if (records.length > 1) {
    return { check: "spf", tone: "bad", key: "mail.spf.several", values: records };
  }
  const terms = records[0]!.trim().split(/\s+/u).slice(1);
  const lookups = terms.filter((t) => SPF_LOOKUPS.test(t)).length;
  const all = terms.find((t) => /^[+?~-]?all$/iu.test(t));
  if (all === "+all" || all === "all") {
    return { check: "spf", tone: "bad", key: "mail.spf.passAll", values: records };
  }
  if (lookups > 10) {
    return { check: "spf", tone: "bad", key: "mail.spf.lookups", values: records, count: lookups };
  }
  if (!all && !terms.some((t) => /^redirect=/iu.test(t))) {
    return { check: "spf", tone: "warn", key: "mail.spf.noAll", values: records };
  }
  if (all === "?all")
    return { check: "spf", tone: "warn", key: "mail.spf.neutral", values: records };
  return { check: "spf", tone: "good", key: "mail.spf.ok", values: records };
}

function dmarc(answer: Answer): MailFinding {
  if (!answer.ok) return { check: "dmarc", tone: "muted", key: "mail.noAnswer", values: [] };
  const records = values(answer).filter((v) => /^v=DMARC1\s*(;|$)/iu.test(v.trim()));
  if (records.length === 0) {
    return { check: "dmarc", tone: "warn", key: "mail.dmarc.none", values: [] };
  }
  if (records.length > 1) {
    return { check: "dmarc", tone: "bad", key: "mail.dmarc.several", values: records };
  }
  const tags = new Map(
    records[0]!
      .split(";")
      .map((part) => part.trim().split("="))
      .filter((kv) => kv.length === 2)
      .map(([k, v]) => [k!.trim().toLowerCase(), v!.trim().toLowerCase()]),
  );
  const policy = tags.get("p") ?? "";
  if (policy === "none") {
    return { check: "dmarc", tone: "warn", key: "mail.dmarc.monitor", values: records };
  }
  if (policy === "quarantine" || policy === "reject") {
    return {
      check: "dmarc",
      tone: "good",
      key: tags.has("rua") ? "mail.dmarc.ok" : "mail.dmarc.okNoReports",
      values: records,
    };
  }
  return { check: "dmarc", tone: "bad", key: "mail.dmarc.invalid", values: records };
}

function dkim(found: readonly { selector: string; answer: Answer }[]): MailFinding {
  const keys = found.filter(({ answer }) =>
    values(answer).some((v) => /(^|;)\s*(v=DKIM1|p=)/iu.test(v)),
  );
  if (keys.length > 0) {
    const revoked = keys.filter(({ answer }) =>
      values(answer).every((v) => /(^|;)\s*p=\s*(;|$)/iu.test(v)),
    );
    return {
      check: "dkim",
      tone: revoked.length === keys.length ? "warn" : "good",
      key: revoked.length === keys.length ? "mail.dkim.revoked" : "mail.dkim.ok",
      values: keys.map(({ selector }) => `${selector}._domainkey`),
    };
  }
  if (found.every(({ answer }) => !answer.ok)) {
    return { check: "dkim", tone: "muted", key: "mail.noAnswer", values: [] };
  }
  return {
    check: "dkim",
    tone: "warn",
    key: "mail.dkim.none",
    values: found.map(({ selector }) => selector),
  };
}

export async function mailCheck(options: {
  readonly lookup: Lookup;
  readonly resolver: string;
  readonly domain: string;
  /** netcup's DNSSEC flag of the zone; `null` = not known (REST API). */
  readonly dnssec: boolean | null;
  readonly selectors?: readonly string[];
  readonly clock?: () => number;
}): Promise<MailCheck> {
  const { lookup, resolver, domain } = options;
  const selectors = options.selectors ?? DKIM_SELECTORS;
  const ask = (name: string, type: string) => lookup.query(resolver, name, type);
  const [mxAnswer, txt, dmarcAnswer, ...dkimAnswers] = await Promise.all([
    ask(domain, "MX"),
    ask(domain, "TXT"),
    ask(`_dmarc.${domain}`, "TXT"),
    ...selectors.map((s) => ask(`${s}._domainkey.${domain}`, "TXT")),
  ]);
  const findings: MailFinding[] = [
    mx(mxAnswer!),
    spf(txt!),
    dkim(selectors.map((selector, i) => ({ selector, answer: dkimAnswers[i]! }))),
    dmarc(dmarcAnswer!),
  ];
  if (options.dnssec !== null) {
    findings.push({
      check: "dnssec",
      tone: options.dnssec ? "good" : "info",
      key: options.dnssec ? "mail.dnssec.on" : "mail.dnssec.off",
      values: [],
    });
  }
  return {
    checkedAt: new Date((options.clock ?? Date.now)()).toISOString(),
    resolver,
    findings,
  };
}
