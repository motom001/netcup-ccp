/** Errors from netcup, shared by the CCP (legacy) and REST clients. */

/** netcup answered with an error (or not at all). `code` is netcup's status code, 0 for none. */
export class CcpError extends Error {
  readonly code: number;
  constructor(message: string, code: number) {
    super(message);
    this.name = "CcpError";
    this.code = code;
  }
}
