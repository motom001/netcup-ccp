/**
 * Website checks: the sites of every account, asked in the background every few minutes and on
 * demand. Only the last result per site is kept (in memory), with the time its verdict began.
 */
import type { SiteResult } from "../../shared/types.ts";
import { verdict, type Probe } from "./probe.ts";

export interface SiteOwner {
  readonly id: string;
  /** All sites of the account (environment and panel). */
  readonly sites: readonly string[];
  /** The probe for this account (demo accounts ask nobody). */
  readonly probe: Probe;
}

/** Sites asked at the same time. */
const AT_ONCE = 4;

export class SiteMonitor {
  private readonly last = new Map<string, SiteResult>();
  private readonly running = new Map<string, Promise<SiteResult[]>>();
  private readonly clock: () => number;

  constructor(clock: () => number = Date.now) {
    this.clock = clock;
  }

  /** The last results of an account's sites, in its order; unchecked sites are left out. */
  results(owner: Pick<SiteOwner, "id" | "sites">): SiteResult[] {
    return owner.sites
      .map((url) => this.last.get(`${owner.id} ${url}`))
      .filter((r): r is SiteResult => r !== undefined);
  }

  /** Asks every site of the account; a check already running is joined. */
  check(owner: SiteOwner): Promise<SiteResult[]> {
    const known = this.running.get(owner.id);
    if (known) return known;
    const run = this.run(owner).finally(() => this.running.delete(owner.id));
    this.running.set(owner.id, run);
    return run;
  }

  private async run(owner: SiteOwner): Promise<SiteResult[]> {
    const queue = [...owner.sites];
    const work = async () => {
      for (let url = queue.shift(); url !== undefined; url = queue.shift()) {
        const probe = await owner.probe.probe(url);
        const now = this.clock();
        const key = `${owner.id} ${url}`;
        const before = this.last.get(key);
        const judged = verdict(url, probe, now);
        this.last.set(key, {
          url,
          checkedAt: new Date(now).toISOString(),
          ...judged,
          since: before && before.tone === judged.tone ? before.since : new Date(now).toISOString(),
        });
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, work));
    // Forget sites no longer listed.
    for (const key of this.last.keys()) {
      if (key.startsWith(`${owner.id} `) && !owner.sites.includes(key.slice(owner.id.length + 1))) {
        this.last.delete(key);
      }
    }
    return this.results(owner);
  }
}
