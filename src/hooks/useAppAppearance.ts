import { useLayoutEffect } from "react";
import { useTheme } from "next-themes";
import {
  APPEARANCE_CHANGED, DEFAULT_APPEARANCE, applyTheme, cacheAppearance,
  fetchAppearance, readAppearance, type Appearance,
} from "@/lib/appearance";

/** App/session lifecycle, never sidebar lifecycle (mobile sidebar is lazy). */
export function useAppAppearance(userId: string | undefined) {
  const { setTheme } = useTheme();
  useLayoutEffect(() => {
    let active = true;
    let generation = 0;
    let pending = false;
    const apply = (appearance: Appearance) => {
      applyTheme(appearance.theme);
      setTheme(appearance.colorMode);
    };
    apply(userId ? readAppearance(userId) : DEFAULT_APPEARANCE);
    if (!userId) return;

    const refresh = async () => {
      if (pending || document.visibilityState === "hidden") return;
      pending = true;
      const started = generation;
      try {
        const appearance = await fetchAppearance();
        if (!active || started !== generation) return;
        cacheAppearance(userId, appearance);
        apply(appearance);
      } catch {
        // Keep the user's cached choice on network failure. Resume/focus/online
        // retries; never write defaults to the server or block the reader.
      } finally { pending = false; }
    };
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ userId: string; appearance: Appearance }>).detail;
      if (detail.userId !== userId) return;
      generation++; // A stale startup response cannot undo a successful save.
      apply(detail.appearance);
    };
    window.addEventListener(APPEARANCE_CHANGED, changed);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    void refresh();
    return () => {
      active = false;
      window.removeEventListener(APPEARANCE_CHANGED, changed);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [userId, setTheme]);
}
