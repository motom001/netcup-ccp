/**
 * Made-up answers for the demo accounts' websites: one fine, one with a certificate running out
 * soon, one down. Nothing is asked over the network.
 */
import type { Probe, SiteProbe } from "./probe.ts";

const DAY = 24 * 60 * 60_000;

export class DemoProbe implements Probe {
  private readonly clock: () => number;

  constructor(clock: () => number = Date.now) {
    this.clock = clock;
  }

  async probe(url: string): Promise<SiteProbe> {
    const host = new URL(url).hostname;
    const cert = (days: number) => ({
      validTo: new Date(this.clock() + days * DAY + DAY / 2).toISOString(),
      issuer: "Example CA",
      problem: null,
    });
    switch (host) {
      case "www.example.net":
        return { status: 301, ms: 95, redirect: "https://example.net/", error: null, tls: cert(9) };
      case "shop.example.com":
        return { status: null, ms: null, redirect: null, error: "ECONNREFUSED", tls: null };
      default:
        return {
          status: 200,
          ms: 140 + host.length * 7,
          redirect: null,
          error: null,
          tls: cert(63),
        };
    }
  }
}
