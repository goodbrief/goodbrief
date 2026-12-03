import { useCallback, useEffect, useRef, useState } from "react";
import { fetchSearchMatches, searchArticles } from "@/lib/api";
import type { Article } from "@/types/rss";

/** No persisted result/auth cache. Every query/security generation owns its
 * controller, result list and progressively loaded evidence. */
export function useArticleSearch(query: string, securityRevision: number, enabled: boolean, automatic = true) {
  const [results, setResults] = useState<Article[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [previewsPending, setPreviewsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const [previewVersion, setPreviewVersion] = useState(0);
  const generation = useRef(0);
  const previewQueue = useRef<{ generation: number; enqueue: (ids: string[]) => void } | null>(null);
  const retry = useCallback(() => setRetryKey(value => value + 1), []);
  const requestPreviews = useCallback((ids: string[]) => previewQueue.current?.enqueue(ids), []);
  const awaitingSubmit = enabled && automatic && Array.from(query.trim()).length === 1;

  useEffect(() => {
    const current = ++generation.current;
    const controller = new AbortController();
    const valid = () => !controller.signal.aborted && generation.current === current;
    const text = query.trim();
    previewQueue.current = null;
    setError(null); setPreviewError(false); setPreviewsPending(false);
    if (!enabled || !text || awaitingSubmit) { setResults(null); setSearching(false); return () => controller.abort(); }
    setResults(null); setSearching(true);
    const timer = setTimeout(async () => {
      let rows: Article[];
      try {
        rows = await searchArticles(text, { signal: controller.signal });
        if (!valid()) return;
        setResults(rows); setSearching(false); // Render before ANY preview work.
      } catch {
        if (valid()) { setError("Search could not be completed. Please retry."); setSearching(false); }
        return;
      }
      const known = new Set(rows.map(row => row.id));
      const requested = new Set<string>();
      const queued: string[] = [];
      let busy = false;
      // Only the view's visible/near-visible rows enqueue work. One bounded
      // worker per query; no hidden-page prefetch or automatic failure loops.
      async function pump() {
        if (busy || !valid()) return;
        busy = true; setPreviewsPending(true);
        try {
          while (queued.length && valid()) {
            const ids = queued.splice(0, 10);
            try {
              const updates = await fetchSearchMatches(text, ids, { signal: controller.signal });
              if (!valid()) return;
              const byId = new Map(updates.map(update => [update.id, update]));
              setResults(previous => valid() ? previous?.map(row => byId.has(row.id) ? { ...row, ...byId.get(row.id) } : row) ?? previous : previous);
            } catch {
              if (!valid()) return;
              setPreviewError(true);
            }
          }
        } finally {
          busy = false;
          if (valid()) setPreviewsPending(false);
        }
      }
      previewQueue.current = { generation: current, enqueue(ids) {
        if (!valid()) return;
        for (const id of ids) {
          if (known.has(id) && !requested.has(id)) { requested.add(id); queued.push(id); }
        }
        if (queued.length) void pump();
      } };
      setPreviewVersion(current); // Re-observe even if a new query has the same IDs.
    }, automatic ? 300 : 0);
    return () => {
      clearTimeout(timer); controller.abort();
      if (previewQueue.current?.generation === current) previewQueue.current = null;
    };
  }, [query, securityRevision, enabled, retryKey, automatic, awaitingSubmit]);

  return { results, setResults, searching, previewsPending, error, previewError, retry, awaitingSubmit, requestPreviews, previewVersion };
}
