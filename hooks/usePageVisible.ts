"use client";

import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

/** False while the tab is in the background: live streams close to free their connection. */
export function usePageVisible() {
  return useSyncExternalStore(subscribe, () => document.visibilityState !== "hidden", () => true);
}
