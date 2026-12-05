import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useRouteField } from "@/hooks/useAppRoute";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { http } from "@/lib/http";

const ListingView = lazy(() => import("./ListingView"));
const listingsPath = "/api/adapter-records/listings";
interface Binding { feedId: string; bindingId: string }

// Mounted inside the approved, account-keyed reader. Share the pending request
// across feed switches and Strict Mode effect replays, including a failed probe.
export function ListingEntry({ feedId }: { feedId?: string }) {
  const request = useRef<Promise<Binding[]> | null>(null);
  const [bindings, setBindings] = useState<Binding[]>([]);
  const [routeFeed] = useRouteField("feed");
  const [listings, setListings] = useRouteField("listings", true);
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

  const hasListing = !!feedId && bindings.some(row => row?.feedId === feedId && row.bindingId);
  if (!open && !hasListing) return null;
  return <Dialog open={open} onOpenChange={next => { if (!next) setListings(null); }}>
    {hasListing && <DialogTrigger asChild><Button asChild variant="ghost" size="sm">
      <Link to={"/?" + new URLSearchParams({ feed: feedId, listings: "1" })}>Listings</Link>
    </Button></DialogTrigger>}
    <DialogContent aria-describedby={undefined} className="max-h-[90dvh] max-w-4xl overflow-y-auto">
      <DialogTitle className="sr-only">Listings</DialogTitle>
      {open && <Suspense fallback={<p role="status">Loading listings…</p>}>
        <ListingView key={routeFeed} path={listingsPath + "/feed/" + encodeURIComponent(routeFeed)} />
      </Suspense>}
    </DialogContent>
  </Dialog>;
}
