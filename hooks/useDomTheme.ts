"use client"

import { useSyncExternalStore } from "react"

// The theme lives on <html> (set by the boot script, then by
// useDesktopAppearance). Components outside the desktop shell, like the toaster,
// read it from there instead of keeping a second copy in React state.
function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
  return () => observer.disconnect()
}

function getSnapshot(): "light" | "dark" {
  return document.documentElement.classList.contains("dark") ? "dark" : "light"
}

function getServerSnapshot(): "light" | "dark" {
  return "light"
}

export function useDomTheme() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}
