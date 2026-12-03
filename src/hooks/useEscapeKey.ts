import { useEffect, useRef } from "react";

/** Calls `onEscape` when the Escape key is pressed. */
export function useEscapeKey(onEscape: () => void, enabled = true) {
  const callback = useRef(onEscape);
  callback.current = onEscape;
  useEffect(() => {
    if (!enabled) return;
    const handler = (e: KeyboardEvent) => {
      // Radix dialogs/popovers and inline editors consume Escape first. Never
      // also close the underlying settings page or mobile sidebar.
      if (e.key !== "Escape" || e.defaultPrevented || e.repeat || e.isComposing) return;
      e.preventDefault();
      callback.current();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [enabled]);
}
