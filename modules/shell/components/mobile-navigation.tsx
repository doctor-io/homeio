"use client";

import { useSyncExternalStore } from "react";

/**
 * Which shell to draw. "phone" and "tablet" are both handheld: a springboard
 * Home with a glass Dock, and one tool filling the screen at a time. A tablet
 * has room for more widgets and Dock icons.
 */
export type ShellLayout = "desktop" | "phone" | "tablet";

/** Kept in step with the `handheld` variant in globals.css. */
export const HANDHELD_QUERY = "(width < 48rem), (pointer: coarse) and (hover: none)";
/** Room for tablet widgets. A phone held sideways is wide but short. */
export const TABLET_QUERY = "(width >= 40rem) and (height >= 37.5rem)";

function subscribeLayout(callback: () => void) {
  const queries = [HANDHELD_QUERY, TABLET_QUERY].map((query) => window.matchMedia(query));
  queries.forEach((media) => media.addEventListener("change", callback));
  return () => queries.forEach((media) => media.removeEventListener("change", callback));
}

function getLayoutSnapshot(): ShellLayout {
  if (!window.matchMedia(HANDHELD_QUERY).matches) return "desktop";
  return window.matchMedia(TABLET_QUERY).matches ? "tablet" : "phone";
}

const getServerLayoutSnapshot = (): ShellLayout => "desktop";

export function useShellLayout(): ShellLayout {
  return useSyncExternalStore(subscribeLayout, getLayoutSnapshot, getServerLayoutSnapshot);
}
