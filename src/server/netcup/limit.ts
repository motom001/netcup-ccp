/**
 * netcup allows 180 requests per minute per customer account, counted over all keys and programs
 * using them. The guard counts the panel's own requests per account, stops itself well below the
 * limit, and after netcup has refused because of it waits a minute instead of asking again.
 */
import { CcpError } from "./errors.ts";

const MINUTE = 60_000;
/** The panel stops here, so other programs on the same account keep room. */
export const OWN_LIMIT = 120;

/** netcup (or the panel itself) refused because of too many requests. */
export class RateLimited extends CcpError {
  /** Requests the panel sent for this account in the last minute. */
  readonly own: number;
  /** Seconds until the panel asks netcup again. */
  readonly seconds: number;
  constructor(own: number, seconds: number) {
    super(`More than 180 requests per minute (panel: ${own}); waiting ${seconds} s`, 0);
    this.name = "RateLimited";
    this.own = own;
    this.seconds = seconds;
  }
}

/** Does netcup's message say it refused because of too many requests? */
export const isRateLimit = (status: number, message: string) =>
  status === 429 || /requests per minute|rate.?limit|too many requests/iu.test(message);

export class RateGuard {
  private sent: number[] = [];
  private blockedUntil = 0;
  private readonly clock: () => number;

  constructor(clock: () => number = Date.now) {
    this.clock = clock;
  }

  /** Requests the panel sent in the last minute. */
  count(): number {
    const now = this.clock();
    this.sent = this.sent.filter((t) => t > now - MINUTE);
    return this.sent.length;
  }

  /** Before each request: refuses while blocked or when the panel itself is at its limit. */
  before(): void {
    const now = this.clock();
    const own = this.count();
    if (this.blockedUntil > now) {
      throw new RateLimited(own, Math.ceil((this.blockedUntil - now) / 1000));
    }
    if (own >= OWN_LIMIT) {
      const oldest = this.sent[0] ?? now;
      throw new RateLimited(own, Math.max(1, Math.ceil((oldest + MINUTE - now) / 1000)));
    }
    this.sent.push(now);
  }

  /** netcup refused because of the limit: no more requests for a minute. */
  refused(): RateLimited {
    this.blockedUntil = this.clock() + MINUTE;
    return new RateLimited(this.count(), MINUTE / 1000);
  }
}
