/** Small hooks of the panel: loading data, the address bar and the chosen customer account. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

export interface Loaded<T> {
  readonly data: T | undefined;
  readonly error: unknown;
  readonly loading: boolean;
  reload(): Promise<void>;
}

/** Loads again whenever `key` changes; an older answer never overwrites a newer one. */
export function useLoad<T>(key: string | null, load: () => Promise<T>): Loaded<T> {
  const [state, setState] = useState<{ key: string | null; data?: T; error?: unknown }>({
    key: null,
  });
  const latest = useRef(load);
  latest.current = load;
  const run = useRef(0);
  const reload = useCallback(async () => {
    if (key === null) return;
    const mine = ++run.current;
    try {
      const data = await latest.current();
      if (mine === run.current) setState({ key, data });
    } catch (error) {
      if (mine === run.current) setState({ key, error });
    }
  }, [key]);
  useEffect(() => {
    void reload();
  }, [reload]);
  const current = state.key === key;
  return {
    data: current ? state.data : undefined,
    error: current ? state.error : undefined,
    loading: key !== null && !current,
    reload,
  };
}

/* The address bar: links inside /workbench change it without loading the page again. */

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function navigate(href: string, replace = false) {
  if (replace) history.replaceState(null, "", href);
  else history.pushState(null, "", href);
  notify();
  window.scrollTo(0, 0);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("popstate", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("popstate", listener);
  };
}

const snapshot = () => location.pathname + location.search;

/** The current path and query; follows links inside the Workbench. */
export function useAddress(): { pathname: string; search: string } {
  const value = useSyncExternalStore(subscribe, snapshot);
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a");
      if (!link || link.target || link.hasAttribute("download")) return;
      const url = new URL(link.href, location.href);
      if (url.origin !== location.origin || !url.pathname.startsWith("/workbench")) return;
      event.preventDefault();
      navigate(url.pathname + url.search + url.hash);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);
  const at = value.indexOf("?");
  return at < 0
    ? { pathname: value, search: "" }
    : { pathname: value.slice(0, at), search: value.slice(at) };
}

const ACCOUNT_KEY = "netcup-ccp.account";

/** The chosen customer account, kept per browser. */
export function useChosenAccount(ids: readonly string[] | undefined) {
  const [chosen, setChosen] = useState<string | null>(() => {
    try {
      return localStorage.getItem(ACCOUNT_KEY);
    } catch {
      return null;
    }
  });
  const choose = useCallback((id: string) => {
    setChosen(id);
    try {
      localStorage.setItem(ACCOUNT_KEY, id);
    } catch {
      /* private mode: only for this page */
    }
  }, []);
  if (!ids) return { account: null, choose };
  const account = chosen && ids.includes(chosen) ? chosen : (ids[0] ?? null);
  return { account, choose };
}
