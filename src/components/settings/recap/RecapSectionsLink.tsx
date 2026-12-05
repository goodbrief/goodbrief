import { useEffect, useState } from "react";
import { useRouteField } from "@/hooks/useAppRoute";
import { recapApi, type Edition } from "@/lib/recapModulesApi";

export default function RecapSectionsLink() {
  const [, setPanel] = useRouteField("panel");
  const [editions, setEditions] = useState<Edition[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let current = true;
    recapApi.editions().then(rows => { if (current) setEditions(rows); })
      .catch(() => { if (current) setError(true); });
    return () => { current = false; };
  }, []);
  return <div className="space-y-1 border-b pb-4 text-sm">
    <a href="?panel=recap-sections" className="text-primary underline" onClick={event => {
      if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        setPanel("recap-sections");
      }
    }}>Sections moved to Settings &gt; Recap sections</a>
    {editions && editions.length > 0 && <p>{editions.map(e => e.label + (e.enabled ? " (enabled)" : " (paused)")).join(", ")}</p>}
    {editions?.length === 0 && <p>Scheduled recaps use the settings below until you create an edition.</p>}
    {error && <p>Edition status is unavailable.</p>}
  </div>;
}
