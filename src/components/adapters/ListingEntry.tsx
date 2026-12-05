import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { http } from "@/lib/http";

const ReaderListing = lazy(() => import("./ReaderListing"));
const listingsPath = "/api/adapter-records/listings";
interface Binding { feedId: string; bindingId: string }

// Mounted inside the approved, account-keyed reader. Share the pending request
// across feed switches and Strict Mode effect replays, including a failed probe.
export function ListingEntry({ feedId }: { feedId?: string }) {
  const request = useRef<Promise<Binding[]> | null>(null);
  const [bindings, setBindings] = useState<Binding[]>([]);
  const eligible = !!feedId;
  useEffect(() => {
    if (!eligible) return;
    let active = true;
    request.current ??= http.get<{ bindings: Binding[] }>(listingsPath, { retry: false, timeoutMs: 10000 })
      .then(result => Array.isArray(result?.bindings) ? result.bindings : []).catch(() => []);
    void request.current.then(rows => { if (active) setBindings(rows); });
    return () => { active = false; };
  }, [eligible]);

  if (!feedId) return null;
  const binding = bindings.find(row => row?.feedId === feedId);
  if (!binding?.bindingId) return null;
  return <Dialog key={binding.bindingId}>
    <DialogTrigger asChild><Button variant="ghost" size="sm">Listings</Button></DialogTrigger>
    <DialogContent aria-describedby={undefined} className="max-h-[90dvh] max-w-4xl overflow-y-auto">
      <DialogTitle className="sr-only">Listings</DialogTitle>
      <Suspense fallback={<p role="status">Loading listings…</p>}>
        <ReaderListing path={listingsPath + "/" + encodeURIComponent(binding.bindingId)} />
      </Suspense>
    </DialogContent>
  </Dialog>;
}
