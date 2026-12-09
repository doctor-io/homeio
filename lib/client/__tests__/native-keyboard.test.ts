/* @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectNativeShell } from "@/lib/client/native";

function stub(platform: string) {
  const handlers: Record<string, (info: { keyboardHeight?: number }) => void> = {};
  const setResizeMode = vi.fn(() => Promise.resolve());
  vi.stubGlobal("Capacitor", {
    getPlatform: () => platform,
    Plugins: {
      Keyboard: {
        addListener: (name: string, cb: (info: { keyboardHeight?: number }) => void) => { handlers[name] = cb; return { remove: vi.fn() }; },
        setAccessoryBarVisible: vi.fn(() => Promise.resolve()),
        setResizeMode,
      },
    },
  });
  return { handlers, setResizeMode };
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("data-keyboard-open");
  document.documentElement.style.removeProperty("--keyboard-inset");
});

describe("connectNativeShell keyboard", () => {
  it("on iOS stops the WebView resize while mounted and lifts content by the inset", () => {
    const { handlers, setResizeMode } = stub("ios");
    const cleanup = connectNativeShell({ onBack: () => false, onResume: () => {} });
    expect(setResizeMode).toHaveBeenCalledWith({ mode: "none" });

    handlers.keyboardWillShow?.({ keyboardHeight: 300 });
    expect(document.documentElement.style.getPropertyValue("--keyboard-inset")).toBe("300px");
    expect(document.documentElement.hasAttribute("data-keyboard-open")).toBe(true);

    cleanup();
    expect(setResizeMode).toHaveBeenLastCalledWith({ mode: "native" });
  });

  it("on Android leaves adjustResize alone and adds no inset on top of it", () => {
    const { handlers, setResizeMode } = stub("android");
    const cleanup = connectNativeShell({ onBack: () => false, onResume: () => {} });
    expect(setResizeMode).not.toHaveBeenCalled();
    expect(handlers.keyboardWillShow).toBeUndefined();
    expect(document.documentElement.hasAttribute("data-keyboard-open")).toBe(false);
    cleanup();
  });
});
