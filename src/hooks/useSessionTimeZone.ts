import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { userTimeZone } from "../../api/src/lib/scheduleTimeZone";
import { scheduleTimeZone } from "@/lib/scheduleTimeZone";
import { fetchProfile } from "@/lib/profileApi";
import type { ReaderTimeZone } from "./useReaderTimeZone";

// IndexSession is keyed by the authenticated owner.
export function useSessionTimeZone(userId: string | undefined, securityRevision: number): ReaderTimeZone {
  const [stored, setStored] = useState<string | null>();
  const generation = useRef(0);
  const onSave = useCallback((zone: string | null) => {
    generation.current++;
    setStored(zone);
  }, []);
  useEffect(() => {
    if (!userId) return;
    let active = true;
    const refresh = async () => {
      const revision = generation.current;
      try {
        const profile = await fetchProfile();
        if (active && generation.current === revision) setStored(profile.preferences?.time_zone || null);
      } catch { /* Retry on focus or security refresh without overwriting a saved zone. */ }
    };
    void refresh();
    window.addEventListener("focus", refresh);
    return () => { active = false; window.removeEventListener("focus", refresh); };
  }, [userId, securityRevision]);
  return useMemo(() => {
    const zone = userTimeZone({ time_zone: stored }, scheduleTimeZone);
    return { zone, displayZone: stored || undefined, draftZone: stored === undefined ? undefined : zone, onSave };
  }, [stored, onSave]);
}
