"use client";

import { useSyncExternalStore } from "react";

/** Kept in step with the `handheld` variant in app/globals.css. */
const HANDHELD_QUERY = "(width < 48rem), (pointer: coarse) and (hover: none)";

function subscribe(callback: () => void) {
  const media = window.matchMedia(HANDHELD_QUERY);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

/** True where the `handheld:` styles apply: a phone, a tablet, or a narrow window. */
export function useHandheldLayout(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(HANDHELD_QUERY).matches,
    () => false,
  );
}
