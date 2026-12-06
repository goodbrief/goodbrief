import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useRouteField } from "@/hooks/useAppRoute";
import { Button } from "@/components/ui/button";
import { http } from "@/lib/http";

export const listingsPath = "/api/adapter-records/listings";
interface Binding { feedId: string; bindingId: string }

// Mounted inside the approved, account-keyed reader. Share the pending request
// across feed switches and Strict Mode effect replays, including a failed probe.
export function ListingEntry({ feedId, onBoundFeed }: { feedId?: string; onBoundFeed?: (id: string | undefined) => void }) {
  const request = useRef<Promise<Binding[]> | null>(null);
  const [bindings, setBindings] = useState<Binding[]>([]);
  const [routeFeed] = useRouteField("feed");
  const [listings] = useRouteField("listings");
  const open = !!routeFeed && listings === "1";
  const eligible = !!feedId && !open;
  useEffect(() => {
    if (!eligible) return;
    let active = true;
    request.current ??= http.get<{ bindings: Binding[] }>(listingsPath, { retry: false, timeoutMs: 10000 })
      .then(result => Array.isArray(result?.bindings) ? result.bindings : []).catch(() => []);
    void request.current.then(rows => { if (active) setBindings(rows); });
    return () => { active = false; };
  }, [eligible]);

  const boundFeed = bindings.some(row => row?.feedId === feedId && row.bindingId) ? feedId : undefined;
  useEffect(() => { onBoundFeed?.(boundFeed); }, [boundFeed, onBoundFeed]);
  if (!boundFeed || open) return null;
  return <Button asChild variant="ghost" size="sm">
    <Link to={"/?" + new URLSearchParams({ feed: boundFeed, listings: "1" })}>Dashboard / Listings</Link>
  </Button>;
}
