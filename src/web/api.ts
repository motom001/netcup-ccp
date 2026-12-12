/** Calls to the panel's JSON API, with the error as a text key the pages translate. */
import type { Texts } from "@basis-app/workbench";

export class ApiFailure extends Error {
  readonly key: string;
  readonly status: number;
  readonly detail: string | undefined;
  constructor(key: string, status: number, detail?: string) {
    super(key);
    this.key = key;
    this.status = status;
    this.detail = detail;
  }
}

export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: init.method ?? "GET",
      credentials: "same-origin",
      headers: init.body === undefined ? {} : { "content-type": "application/json" },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  } catch {
    throw new ApiFailure("error.network", 0);
  }
  if (response.status === 204) return undefined as T;
  const data = (await response.json().catch(() => ({}))) as { error?: string; detail?: string };
  if (!response.ok) {
    throw new ApiFailure(data.error ?? "error.internal", response.status, data.detail);
  }
  return data as T;
}

/** The text of an error for the person. */
export const errorText = (texts: Texts, error: unknown) =>
  error instanceof ApiFailure
    ? texts.t(error.key, { detail: error.detail ?? "" })
    : texts.t("error.internal");
