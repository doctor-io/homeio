// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "@/lib/client/copy-text";

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("copyText on plain http, where navigator.clipboard is missing", () => {
  it("copies from inside the open dialog, which takes the focus back from outside", async () => {
    vi.stubGlobal("navigator", {});
    document.body.innerHTML = '<div role="dialog"><button>Copy</button></div>';
    const dialog = document.querySelector('[role="dialog"]')!;
    const button = document.querySelector("button")!;
    document.addEventListener("focusin", (event) => dialog.contains(event.target as Node) || button.focus());
    button.focus();

    let copied = "";
    document.execCommand = vi.fn(() => {
      copied = (document.activeElement as HTMLTextAreaElement).value;
      return true;
    });

    expect(await copyText("https://ahmed.homeio.me")).toBe(true);
    expect(copied).toBe("https://ahmed.homeio.me");
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("says so when the browser refuses", async () => {
    vi.stubGlobal("navigator", {});
    document.execCommand = vi.fn(() => false);
    expect(await copyText("x")).toBe(false);
  });
});
