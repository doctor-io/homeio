/** Keys a phone keyboard lacks, shown in a bar above it in the Terminal. */
export type TerminalKey =
  | { id: string; label: string; ariaLabel: string; kind: "send"; data: string }
  | { id: "ctrl" | "alt"; label: string; ariaLabel: string; kind: "modifier" };

export const TERMINAL_KEYS: readonly TerminalKey[] = [
  { id: "esc", label: "esc", ariaLabel: "Escape", kind: "send", data: "\x1b" },
  { id: "tab", label: "tab", ariaLabel: "Tab", kind: "send", data: "\t" },
  { id: "ctrl", label: "ctrl", ariaLabel: "Control", kind: "modifier" },
  { id: "alt", label: "alt", ariaLabel: "Alt", kind: "modifier" },
  { id: "left", label: "←", ariaLabel: "Left arrow", kind: "send", data: "\x1b[D" },
  { id: "up", label: "↑", ariaLabel: "Up arrow", kind: "send", data: "\x1b[A" },
  { id: "down", label: "↓", ariaLabel: "Down arrow", kind: "send", data: "\x1b[B" },
  { id: "right", label: "→", ariaLabel: "Right arrow", kind: "send", data: "\x1b[C" },
  { id: "pipe", label: "|", ariaLabel: "Pipe", kind: "send", data: "|" },
  { id: "tilde", label: "~", ariaLabel: "Tilde", kind: "send", data: "~" },
  { id: "slash", label: "/", ariaLabel: "Slash", kind: "send", data: "/" },
  { id: "dash", label: "-", ariaLabel: "Dash", kind: "send", data: "-" },
];

export type TerminalModifiers = { ctrl: boolean; alt: boolean };

/**
 * The bytes for one keystroke typed while Ctrl or Alt on the key bar is on.
 * Ctrl turns a letter or one of @ [ \ ] ^ _ ? into its control character, as a
 * hardware keyboard would; Alt sends Escape first.
 */
export function applyTerminalModifiers(data: string, modifiers: TerminalModifiers): string {
  let result = data;
  if (modifiers.ctrl && result.length === 1) {
    const char = result.toUpperCase();
    const code = char.charCodeAt(0);
    if (code >= 64 && code <= 95) result = String.fromCharCode(code - 64);
    else if (char === "?") result = "\x7f";
    else if (char === " ") result = "\x00";
  }
  if (modifiers.alt) result = `\x1b${result}`;
  return result;
}

/**
 * Arrow keys as the running program expects them: CSI (ESC [) normally, SS3
 * (ESC O) once it turns on application cursor mode, as vim and less do.
 */
export function cursorKeyData(data: string, applicationCursorMode: boolean): string {
  if (!applicationCursorMode) return data;
  const match = /^\x1b\[([ABCD])$/.exec(data);
  return match ? `\x1bO${match[1]}` : data;
}
