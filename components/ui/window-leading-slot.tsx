"use client";

import { createContext, useContext } from "react";

/**
 * Spots in a window's title bar that the window's app can fill through a
 * portal. `leading` is where the icon is — the App Store puts its Back button
 * there, an app window its logo — and the icon steps aside while it holds
 * something. `center` sits between the title and the window controls, for
 * tabs.
 */
export type WindowHeaderSlots = { leading: HTMLElement | null; center: HTMLElement | null };

export const WindowHeaderSlotsContext = createContext<WindowHeaderSlots>({ leading: null, center: null });

export function useWindowHeaderSlots() {
  return useContext(WindowHeaderSlotsContext);
}

export function useWindowLeadingSlot() {
  return useContext(WindowHeaderSlotsContext).leading;
}
