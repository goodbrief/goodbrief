import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode, type SetStateAction } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { readRoute, writeRouteField, type AppRoute } from "@/lib/navigation";

import { canonicalSettings } from "@/lib/settingsNavigation";

type Change = <K extends keyof AppRoute>(key: K, value: SetStateAction<AppRoute[K]>, replace?: boolean) => void;
const RouteContext = createContext<{ route: AppRoute; change: Change } | null>(null);

export function AppRouteProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const current = useRef(location);
  current.current = location;
  const pending = useRef<{ base: string; search: string; replace: boolean } | null>(null);
  const change: Change = useCallback((key, update, replace = false) => {
    // Coalesce existing multi-setter navigation handlers into ONE history entry.
    // The URL is the only persisted state; no two-way effect synchronization.
    const first = !pending.current;
    const transaction = pending.current ?? { base: current.current.key, search: current.current.search, replace };
    const previous = readRoute(transaction.search)[key];
    const value = typeof update === "function" ? (update as (value: typeof previous) => typeof previous)(previous) : update;
    transaction.search = writeRouteField(transaction.search, key, value);
    transaction.replace = transaction.replace && replace;
    pending.current = transaction;
    if (first) queueMicrotask(() => {
      const next = pending.current;
      pending.current = null;
      if (!next || next.base !== current.current.key || next.search === current.current.search) return;
      const panelChanged = new URLSearchParams(next.search).get("panel") !== new URLSearchParams(current.current.search).get("panel");
      const target = canonicalSettings(next.search, panelChanged ? "" : current.current.hash);
      navigate({ pathname: current.current.pathname, ...target }, { replace: next.replace });
    });
  }, [navigate]);
  const { search, hash } = canonicalSettings(location.search, location.hash);
  useEffect(() => {
    if (search !== location.search || hash !== location.hash) navigate({ pathname: location.pathname, search, hash }, { replace: true });
  }, [location, search, hash, navigate]);
  const route = useMemo(() => readRoute(search), [search]);
  return <RouteContext.Provider value={{ route, change }}>{children}</RouteContext.Provider>;
}

export function useRouteField<K extends keyof AppRoute>(key: K, replace = false): [AppRoute[K], (value: SetStateAction<AppRoute[K]>) => void] {
  const context = useContext(RouteContext);
  if (!context) throw new Error("URL navigation requires AppRouteProvider");
  const { route, change } = context;
  // Avoid list refetches when unrelated URL fields change.
  const serialized = JSON.stringify(route[key]);
  const value = useMemo(() => route[key], [serialized]);
  const set = useCallback((value: SetStateAction<AppRoute[K]>) => change(key, value, replace), [change, key, replace]);
  return [value, set];
}

export function useRoutePanel(name: NonNullable<AppRoute["panel"]>): [boolean, (open: boolean) => void] {
  const [panel, setPanel] = useRouteField("panel");
  return [panel === name, useCallback((open: boolean) => {
    setPanel(current => open ? name : current === name ? null : current);
  }, [name, setPanel])];
}
