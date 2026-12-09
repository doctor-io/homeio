import { flushSync } from "react-dom";

/**
 * Runs a state change inside a same-document View Transition (Safari 18+,
 * Chrome 111+), tagged on <html data-vt> so CSS can pick the animation:
 * "open", "close", "page-next", "page-prev". Without support, or with reduced
 * motion, the change simply happens.
 */
export function withViewTransition(type: string, update: () => void) {
  if (typeof document === "undefined") { update(); return; }
  const doc = document as Document & { startViewTransition?: (callback: () => void) => { finished: Promise<void> } };
  const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  // The Animations switch in Settings (useDesktopAppearance) turns them off too.
  const switchedOff = document.documentElement.dataset.desktopAnimations === "off";
  if (!doc.startViewTransition || reduced || switchedOff || document.visibilityState !== "visible") { update(); return; }
  const root = document.documentElement;
  root.dataset.vt = type;
  try {
    const transition = doc.startViewTransition(() => { flushSync(update); });
    void transition.finished.finally(() => {
      if (root.dataset.vt === type) delete root.dataset.vt;
    });
  } catch {
    delete root.dataset.vt;
    update();
  }
}
