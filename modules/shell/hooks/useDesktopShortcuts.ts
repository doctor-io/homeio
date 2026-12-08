"use client";

import { useEffect, type Dispatch, type SetStateAction } from "react";
import type { TaskbarPanel } from "@/modules/shell/components/taskbar";

const toggleLauncher = (current: TaskbarPanel | null) => (current === "launcher" ? null : "launcher");

/**
 * Shortcuts. The Super key on its own (⊞ on Windows and Linux, ⌘ on a Mac)
 * opens the launcher, as on every desktop: pressed and released with no
 * other key in between, so ⌘C and friends never trigger it. Ctrl/⌘ K is
 * kept as a second way in, Ctrl/⌘ L locks, Escape closes a panel.
 */
export function useDesktopShortcuts(
  setPanel: Dispatch<SetStateAction<TaskbarPanel | null>>,
  setLockState: (locked: boolean) => void,
) {
  useEffect(() => {
    // When ⌘ went down: 0 when it doesn't count. ⌘ Tab back into the browser
    // ends with a ⌘ press and release the page sees as soon as it has focus,
    // so a press right after focus, or a long hold, is not the Super key.
    let superDownAt = 0;
    let focusedAt = 0;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Meta" || event.key === "OS") {
        const now = performance.now();
        superDownAt = !event.repeat && now - focusedAt > 300 ? now : 0;
        return;
      }
      superDownAt = 0;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "l") {
        event.preventDefault();
        setLockState(true);
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPanel(toggleLauncher);
        return;
      }
      if (event.key === "Escape") {
        setPanel(null);
      }
    }

    function handleKeyUp(event: KeyboardEvent) {
      if ((event.key === "Meta" || event.key === "OS") && superDownAt) {
        const held = performance.now() - superDownAt;
        superDownAt = 0;
        if (held < 700) setPanel(toggleLauncher);
      }
    }

    function cancelSuper() {
      superDownAt = 0;
    }

    function handleFocus() {
      superDownAt = 0;
      focusedAt = performance.now();
    }

    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("keyup", handleKeyUp, true);
    window.addEventListener("pointerdown", cancelSuper, true);
    window.addEventListener("blur", cancelSuper);
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleFocus);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("keyup", handleKeyUp, true);
      window.removeEventListener("pointerdown", cancelSuper, true);
      window.removeEventListener("blur", cancelSuper);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleFocus);
    };
  }, [setLockState, setPanel]);
}
