import { useEffect, useState } from "react";
import { ALL_NAV_SECTIONS, DEFAULT_ORDER } from "@/components/NavCustomizer";
import { fetchUserPreferences, saveUserPreferences } from "@/lib/preferencesApi";
import { getCurrentUser } from "@/lib/auth";

export function useNavigationPreferences(userId?: string, securityRevision = 0) {
  const [navOrder, setNavOrder] = useState<string[]>(DEFAULT_ORDER);
  const [navHidden, setNavHidden] = useState<string[]>([]);
  useEffect(() => {
    if (!userId) return;
    let active = true;
    void fetchUserPreferences().then(p => {
      if (!active) return;
      const saved = (p.sidebar_sections?.navOrder || []).filter(k => ALL_NAV_SECTIONS.some(s => s.key === k));
      setNavOrder([...saved, ...DEFAULT_ORDER.filter(k => !saved.includes(k))]);
      setNavHidden(p.sidebar_sections?.navHidden || []);
    }).catch(() => {});
    return () => { active = false; };
  }, [userId, securityRevision]);
  const saveNavigation = async (order: string[], hidden: string[]) => {
    const prefs = await fetchUserPreferences();
    if (!userId || getCurrentUser()?.id !== userId) throw new Error("Your account changed. Open settings again.");
    await saveUserPreferences({ sidebar_sections: { ...prefs.sidebar_sections, navOrder: order, navHidden: hidden } });
    if (getCurrentUser()?.id === userId) { setNavOrder(order); setNavHidden(hidden); }
  };
  return { navOrder, navHidden, saveNavigation };
}
