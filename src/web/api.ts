/** Calls to the panel's JSON API, with the error as a text key the pages translate. */
import type { Texts } from "@basis-app/workbench";

export class ApiFailure extends Error {
  readonly key: string;
  readonly status: number;
  readonly detail: string | undefined;
  /** Further values the server sent for the text (e.g. seconds to wait). */
  readonly values: Record<string, string | number>;
  constructor(
    key: string,
    status: number,
    detail?: string,
    values: Record<string, string | number> = {},
  ) {
    super(key);
    this.key = key;
    this.status = status;
    this.detail = detail;
    this.values = values;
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
  const data = (await response.json().catch(() => ({}))) as {
    error?: string;
    detail?: string;
  } & Record<string, unknown>;
  if (!response.ok) {
    const values: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(data)) {
      if (typeof v === "number" || (typeof v === "string" && k !== "error")) values[k] = v;
    }
    throw new ApiFailure(data.error ?? "error.internal", response.status, data.detail, values);
  }
  return data as T;
}

/** The text of an error for the person. */
export const errorText = (texts: Texts, error: unknown) =>
  error instanceof ApiFailure
    ? texts.t(error.key, { ...error.values, detail: error.detail ?? "" })
    : texts.t("error.internal");
