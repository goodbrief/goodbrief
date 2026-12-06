import { useEffect, useMemo, useState, type ReactNode, type SetStateAction } from "react";
import { useRouteField } from "@/hooks/useAppRoute";
import { validateControl } from "../../../api/src/lib/mcpControlSchema";
import { listingStateSchema } from "../../../api/src/adapterEngine/listing/stateSchema";
import { ApiError, http } from "@/lib/http";
import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { Button } from "@/components/ui/button";
import type { ListingPage } from "../../../api/src/adapterEngine/listing/types";
import type { ListingState, StatisticBlock } from "../../../api/src/adapterEngine/listing/types";
import { ListingPanel } from "./ListingPanel";

function useListingRequest<T>(path: string, query: string, enabled: boolean) {
  const [result, setResult] = useState<{ data?: T; key?: string; error?: string }>({});
  const key = path + query;
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    http.get<T>(path, { query: { state: query }, signal: controller.signal, retry: false }).then(data => {
      if (!controller.signal.aborted) setResult({ data, key });
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.status === 404) setResult({ key, error: "Listing unavailable." });
      else setResult(prev => ({ data: prev.data, key, error: "The listing request failed." }));
    });
    return () => controller.abort();
  }, [path, query, key, enabled]);
  return { ...result, busy: result.key !== key, error: result.key === key ? result.error : undefined };
}

function readListingState(encoded: string): ListingState | null {
  if (!encoded) return {};
  try {
    const parsed = JSON.parse(encoded);
    validateControl(parsed, listingStateSchema);
    return parsed;
  } catch { return null; }
}

export default function ListingView({ path, emails, onExit, emailCount }: { path: string; emails?: ReactNode; onExit?: () => void; emailCount?: number }) {
  const { zone } = useReaderTimeZone();
  const [encoded, setEncoded] = useRouteField("listingState", true);
  const state = useMemo(() => readListingState(encoded), [encoded]);
  const setState = (update: SetStateAction<ListingState>) => {
    if (!routeTab) setTab(tab);
    setEncoded(previous => JSON.stringify(typeof update === "function" ? update(readListingState(previous) ?? {}) : update));
  };
  const [routeTab, setTab] = useRouteField("listingTab");
  // Existing shared filter and page URLs open the grid they describe.
  const tab = routeTab ?? (encoded ? "listings" : "dashboard");
  const page = useListingRequest<ListingPage>(path, JSON.stringify({ ...state, zone }), !!state);
  const stats = useListingRequest<StatisticBlock[]>(path + "/statistics",
    JSON.stringify({ filters: state?.filters, dedup: state?.dedup, q: state?.q, zone }), !!page.data?.hasStatistics && tab === "dashboard" && !!state);
  const reset = encoded && <Button variant="outline" onClick={() => setEncoded("")}>Reset listing view</Button>;
  const exit = onExit && <Button variant="ghost" onClick={onExit}>Back to feed</Button>;
  if (!state) return <div><p role="alert">Invalid listing view.</p>{reset}{exit}</div>;
  if (page.error && !page.data) return <div><p role="alert">{page.error}</p>{reset}{exit}</div>;
  if (!page.data) return <p role="status">Loading listings…</p>;
  return <div className="min-w-0 space-y-4">
    {page.error && <div><p role="alert">{page.error} Adjust the filters to try again.</p>{reset}</div>}
    <ListingPanel emails={emails} emailCount={emailCount} model={page.data} state={state} setState={setState} busy={page.busy}
      tab={tab} setTab={setTab} statistics={stats.data}
      status={stats.error ? <p role="alert">{stats.error}</p> : stats.busy ? <p role="status">Loading statistics…</p> : undefined} />
  </div>;
}
