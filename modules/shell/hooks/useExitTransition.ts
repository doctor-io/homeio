"use client";

import { useEffect, useState } from "react";

/**
 * Keeps a panel mounted for its closing animation. `state` goes "open" →
 * "closed", and `mounted` drops once the close has played (or at once when
 * motion is off), so everything that opens also closes with an animation.
 */
export function useExitTransition(open: boolean, closeMs = 160) {
  const [mounted, setMounted] = useState(open);

  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    const reduced =
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      document.documentElement.dataset.desktopAnimations === "off";
    if (reduced) {
      setMounted(false);
      return;
    }
    const timer = window.setTimeout(() => setMounted(false), closeMs);
    return () => window.clearTimeout(timer);
  }, [open, closeMs]);

  return { mounted: open || mounted, state: open ? ("open" as const) : ("closed" as const) };
}
