/**
 * A stand-in sign-in until @basis-app/server is on npm: one admin with the password from
 * ADMIN_PASSWORD. Sessions live in memory only (a restart signs everyone out), the cookie is
 * HttpOnly and SameSite=Strict, failed tries slow down. Without ADMIN_PASSWORD the panel is open:
 * then only run it in your own network or behind a proxy with its own sign-in.
 *
 * READ_TOKEN lets another program (CustosHome's netcup_ccp package) read without a cookie: with
 * `Authorization: Bearer <token>` it may GET what `READ_PATHS` names, nothing else.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const COOKIE = "ccp_session";
const SESSION_MS = 12 * 60 * 60 * 1000;
/** Failed tries per minute before every try is refused for that minute. */
const MAX_FAILED = 10;

const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();

/** What the read token may GET: accounts, domains, zones and their status, servers, websites. */
export const READ_PATHS: readonly RegExp[] = [
  /^\/api\/(netcup-accounts|container)$/u,
  /^\/api\/(dns|servers|sites)\/[^/]+$/u,
  /^\/api\/dns\/[^/]+\/[^/]+(\/status|\/mail)?$/u,
];

/** Shortest read token taken; a shorter one is refused at start. */
export const READ_TOKEN_MIN = 24;

export class SignIn {
  private readonly sessions = new Map<string, number>();
  private failed: number[] = [];
  private readonly hash: Buffer | null;
  private readonly readHash: Buffer | null;
  private readonly clock: () => number;

  constructor(
    password: string | null,
    clock: () => number = Date.now,
    readToken: string | null = null,
  ) {
    this.clock = clock;
    this.hash = password ? digest(password) : null;
    this.readHash = readToken && readToken.length >= READ_TOKEN_MIN ? digest(readToken) : null;
  }

  /** The bearer token a request carries, or null. */
  static bearerOf(request: Request): string | null {
    const match = /^Bearer\s+(\S+)$/iu.exec(request.headers.get("authorization") ?? "");
    return match ? match[1]! : null;
  }

  /**
   * How a request with a bearer token fares: "none" without one, "read" when it is the read
   * token and the request only reads what READ_PATHS names, "wrong" or "refused" otherwise.
   */
  readAccess(request: Request): "none" | "read" | "wrong" | "refused" {
    const token = SignIn.bearerOf(request);
    if (token === null) return "none";
    if (!this.readHash || !timingSafeEqual(digest(token), this.readHash)) return "wrong";
    if (request.method !== "GET" && request.method !== "HEAD") return "refused";
    const path = new URL(request.url).pathname;
    return READ_PATHS.some((p) => p.test(path)) ? "read" : "refused";
  }

  get required(): boolean {
    return this.hash !== null;
  }

  private tokenOf(request: Request): string | null {
    const cookie = request.headers.get("cookie") ?? "";
    for (const part of cookie.split(";")) {
      const [name, ...value] = part.trim().split("=");
      if (name === COOKIE) return value.join("=");
    }
    return null;
  }

  signedIn(request: Request): boolean {
    const bearer = this.readAccess(request);
    if (bearer !== "none") return bearer === "read";
    if (!this.hash) return true;
    const token = this.tokenOf(request);
    if (!token) return false;
    const key = digest(token).toString("hex");
    const until = this.sessions.get(key);
    if (until === undefined) return false;
    if (until < this.clock()) {
      this.sessions.delete(key);
      return false;
    }
    return true;
  }

  /** Checks the password; on success the `Set-Cookie` value, otherwise `null` or "busy". */
  async signIn(password: string, secure: boolean): Promise<string | null | "busy"> {
    if (!this.hash) return null;
    const now = this.clock();
    this.failed = this.failed.filter((t) => t > now - 60_000);
    if (this.failed.length >= MAX_FAILED) return "busy";
    if (!timingSafeEqual(digest(password), this.hash)) {
      this.failed.push(now);
      await new Promise((r) => setTimeout(r, 400));
      return null;
    }
    const token = randomBytes(32).toString("base64url");
    this.sessions.set(digest(token).toString("hex"), now + SESSION_MS);
    return this.cookie(token, SESSION_MS / 1000, secure);
  }

  signOut(request: Request, secure: boolean): string {
    const token = this.tokenOf(request);
    if (token) this.sessions.delete(digest(token).toString("hex"));
    return this.cookie("", 0, secure);
  }

  private cookie(value: string, maxAge: number, secure: boolean): string {
    return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
  }
}
