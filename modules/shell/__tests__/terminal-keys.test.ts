import { describe, expect, it } from "vitest";
import { applyTerminalModifiers, cursorKeyData, TERMINAL_KEYS } from "@/modules/shell/lib/terminal-keys";

describe("terminal key bar", () => {
  it("turns letters into control characters while Ctrl is on", () => {
    expect(applyTerminalModifiers("c", { ctrl: true, alt: false })).toBe("\x03");
    expect(applyTerminalModifiers("D", { ctrl: true, alt: false })).toBe("\x04");
    expect(applyTerminalModifiers("[", { ctrl: true, alt: false })).toBe("\x1b");
    expect(applyTerminalModifiers("?", { ctrl: true, alt: false })).toBe("\x7f");
  });

  it("prefixes Escape for Alt and leaves other input alone", () => {
    expect(applyTerminalModifiers("b", { ctrl: false, alt: true })).toBe("\x1bb");
    expect(applyTerminalModifiers("x", { ctrl: true, alt: true })).toBe("\x1b\x18");
    expect(applyTerminalModifiers("ls", { ctrl: true, alt: false })).toBe("ls");
    expect(applyTerminalModifiers("q", { ctrl: false, alt: false })).toBe("q");
  });

  it("sends the standard sequences for arrows and escape", () => {
    const data = Object.fromEntries(TERMINAL_KEYS.flatMap((key) => (key.kind === "send" ? [[key.id, key.data]] : [])));
    expect(data.esc).toBe("\x1b");
    expect(data.up).toBe("\x1b[A");
    expect(data.left).toBe("\x1b[D");
  });

  it("switches arrows to SS3 in application cursor mode", () => {
    expect(cursorKeyData("\x1b[A", true)).toBe("\x1bOA");
    expect(cursorKeyData("\x1b[D", false)).toBe("\x1b[D");
    expect(cursorKeyData("\t", true)).toBe("\t");
  });
});
