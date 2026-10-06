"use client";

import { createContext, useContext } from "react";

/**
 * A spot at the start of a window's title bar, where the icon is, that the
 * window's app can fill through a portal — the App Store puts its Back button
 * there. While it holds something the app icon steps aside.
 */
export const WindowLeadingSlotContext = createContext<HTMLElement | null>(null);

export function useWindowLeadingSlot() {
  return useContext(WindowLeadingSlotContext);
}
