"use client";

import type { TerminalOutputLine } from "@/lib/shared/contracts/terminal";
import { useTerminalCommand } from "@/modules/shell/hooks/useTerminalCommand";
import { Search, X } from "@/components/icons/platform-icons";
import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type FocusEvent,
} from "react";

type TermLine = {
  type: "input" | "output" | "error" | "info" | "warn" | "dim";
  content: string;
};

type TerminalCommandRequest = {
  id: number;
  command: string;
} | null;


/** Maximum lines kept in the scrollback buffer to avoid DOM bloat. */
const MAX_SCROLLBACK_LINES = 2000;

/**
 * Commands available for Tab completion.
 * Keep in sync with ALLOWED_COMMANDS in lib/server/modules/terminal/service.ts
 */
const COMPLETABLE_COMMANDS = [
  "help",
  "ls",
  "cd",
  "pwd",
  "cat",
  "echo",
  "whoami",
  "hostname",
  "uname",
  "uptime",
  "df",
  "free",
  "docker",
  "ping",
  "ip",
  "date",
  "history",
  "clear",
];

const LINE_COLOURS: Record<TermLine["type"], string> = {
  input: "",
  output: "",
  error: "text-[#FF8A8A]",
  warn: "text-[#F5B454]",
  info: "text-[#8DB8FF]",
  dim: "text-[#8B919C]",
};

function mapOutputLine(line: TerminalOutputLine): TermLine {
  return { type: line.type, content: line.content };
}

/**
 * The command terminal: one command at a time over HTTP, limited to an allow
 * list. Only used where the interactive terminal is not available (#58).
 */
export function CommandTerminal({
  commandRequest = null,
  readOnly = false,
  clearSignal = 0,
}: {
  commandRequest?: TerminalCommandRequest;
  readOnly?: boolean;
  /** Bumped by the window's "Clear the screen" button. */
  clearSignal?: number;
}) {
  const rootRef = useRef<HTMLDivElement>(null);

  const [lines, setLines] = useState<TermLine[]>([]);
  const [currentInput, setCurrentInput] = useState("");
  const [cwd, setCwd] = useState("~");
  const [commandHistory, setCommandHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);


  /** Search state */
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMatchIndex, setSearchMatchIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const focusFrameRef = useRef<number | null>(null);
  const lastCommandRequestIdRef = useRef<number | null>(null);
  const executionQueueRef = useRef(Promise.resolve());

  /** AbortController for the in-flight HTTP request. */
  const abortControllerRef = useRef<AbortController | null>(null);

  /**
   * Pending cursor position to restore after a state-triggered re-render.
   * Used by readline shortcuts (Ctrl+W, Ctrl+K, Ctrl+U) that change the
   * input value AND need to reposition the cursor.
   */
  const nextCursorPosRef = useRef<number | null>(null);

  /** Tab completion session: tracks the partial input and candidate list. */
  const tabStateRef = useRef<{
    partial: string;
    matches: string[];
    idx: number;
  } | null>(null);

  const { executeCommand, isExecuting } = useTerminalCommand();

  // ── Scroll to bottom instantly on new output ──────────────────────────────
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [lines]);

  // ── Restore cursor position after value changes (readline shortcuts) ───────
  useEffect(() => {
    if (nextCursorPosRef.current !== null && inputRef.current) {
      const pos = nextCursorPosRef.current;
      nextCursorPosRef.current = null;
      inputRef.current.setSelectionRange(pos, pos);
    }
  }, [currentInput]);

  // ── Auto-focus when execution finishes ─────────────────────────────────────
  useEffect(() => {
    if (!isExecuting && !readOnly) {
      inputRef.current?.focus();
    }
  }, [isExecuting, readOnly]);

  // ── Focus search input when panel opens ───────────────────────────────────
  useEffect(() => {
    if (searchOpen) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }, [searchOpen]);

  // ── Cleanup on unmount ────────────────────────────────────────────────────
  useEffect(() => {
    return () => {
      if (focusFrameRef.current !== null) {
        cancelAnimationFrame(focusFrameRef.current);
      }
      abortControllerRef.current?.abort();
    };
  }, []);

  // ── Search match indices (memoised) ───────────────────────────────────────
  const searchMatchLineIndices = useMemo(() => {
    if (!searchQuery.trim()) return [];
    const q = searchQuery.toLowerCase();
    return lines.reduce<number[]>((acc, line, i) => {
      if (line.content.toLowerCase().includes(q)) acc.push(i);
      return acc;
    }, []);
  }, [lines, searchQuery]);

  // ── Scroll to current search match ────────────────────────────────────────
  useEffect(() => {
    if (!searchOpen || searchMatchLineIndices.length === 0) return;
    const lineIdx = searchMatchLineIndices[searchMatchIndex];
    scrollRef.current
      ?.querySelector(`[data-line-index="${lineIdx}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [searchMatchIndex, searchOpen, searchMatchLineIndices]);

  // ─────────────────────────────────────────────────────────────────────────
  // Helpers
  // ─────────────────────────────────────────────────────────────────────────

  const scheduleFocusInput = useCallback(() => {
    if (focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current);
    }
    focusFrameRef.current = requestAnimationFrame(() => {
      inputRef.current?.focus();
      focusFrameRef.current = null;
    });
  }, []);

  const focusInput = useCallback(() => {
    if (readOnly) return;
    inputRef.current?.focus();
  }, [readOnly]);

  function handleInputBlur(event: FocusEvent<HTMLInputElement>) {
    if (readOnly) return;
    const nextTarget = event.relatedTarget as Node | null;
    if (nextTarget && rootRef.current?.contains(nextTarget)) return;
    scheduleFocusInput();
  }

  /** Append lines to the output buffer, respecting the scrollback cap. */
  const appendLines = useCallback((newLines: TermLine[]) => {
    setLines((prev) => {
      const combined = [...prev, ...newLines];
      return combined.length > MAX_SCROLLBACK_LINES
        ? combined.slice(combined.length - MAX_SCROLLBACK_LINES)
        : combined;
    });
  }, []);

  function navigateSearchMatch(direction: "prev" | "next") {
    if (searchMatchLineIndices.length === 0) return;
    const len = searchMatchLineIndices.length;
    setSearchMatchIndex((idx) =>
      direction === "next" ? (idx + 1) % len : (idx - 1 + len) % len,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Command execution
  // ─────────────────────────────────────────────────────────────────────────

  const runCommand = useCallback(
    async (inputValue: string) => {
      const input = inputValue.trim();
      if (!input) return;

      if (input === "clear") {
        setLines([]);
        setCommandHistory((prev) => [...prev, input]);
        setHistoryIndex(-1);
        return;
      }

      const history = [...commandHistory, input];
      appendLines([{ type: "input", content: input }]);
      setCommandHistory(history);
      setHistoryIndex(-1);

      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        const result = await executeCommand(
          { command: input, cwd, history },
          controller.signal,
        );
        abortControllerRef.current = null;

        setCwd(result.cwd);

        if (result.lines.some((line) => line.content === "__CLEAR__")) {
          setLines([]);
          return;
        }

        // "exit 0 · 0.4 s" after every command, as on the board.
        appendLines([
          ...result.lines.map(mapOutputLine),
          { type: "dim", content: `exit ${result.exitCode ?? "?"} · ${(result.durationMs / 1000).toFixed(1)} s` },
          { type: "output", content: "" },
        ]);
      } catch (error) {
        abortControllerRef.current = null;
        if (error instanceof Error && error.name === "AbortError") return;
        appendLines([
          {
            type: "error",
            content:
              error instanceof Error
                ? error.message
                : "Failed to execute command",
          },
        ]);
      }
    },
    [commandHistory, cwd, executeCommand, appendLines],
  );

  const enqueueCommand = useCallback(
    (value: string) => {
      executionQueueRef.current = executionQueueRef.current
        .then(() => runCommand(value))
        .catch(() => undefined);
    },
    [runCommand],
  );

  // ─────────────────────────────────────────────────────────────────────────
  // Form / keyboard handlers
  // ─────────────────────────────────────────────────────────────────────────

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    tabStateRef.current = null;
    enqueueCommand(currentInput);
    setCurrentInput("");
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    const ctrl = e.ctrlKey || e.metaKey;

    // ── Ctrl+C — interrupt or clear input ───────────────────────────────
    if (e.key === "c" && ctrl) {
      e.preventDefault();
      tabStateRef.current = null;
      if (isExecuting) {
        abortControllerRef.current?.abort();
        appendLines([{ type: "input", content: "^C" }]);
      } else {
        appendLines([
          {
            type: "input",
            content: `${currentInput}^C`,
          },
        ]);
        setCurrentInput("");
        setHistoryIndex(-1);
      }
      return;
    }

    // ── Ctrl+F — toggle search panel ────────────────────────────────────
    if (e.key === "f" && ctrl) {
      e.preventDefault();
      setSearchOpen((open) => !open);
      return;
    }

    // ── Ctrl+L — clear ──────────────────────────────────────────────────
    if (e.key === "l" && e.ctrlKey) {
      e.preventDefault();
      setLines([]);
      return;
    }

    // ── Ctrl+A — move cursor to beginning of line ────────────────────────
    if (e.key === "a" && e.ctrlKey) {
      e.preventDefault();
      inputRef.current?.setSelectionRange(0, 0);
      return;
    }

    // ── Ctrl+E — move cursor to end of line ─────────────────────────────
    if (e.key === "e" && e.ctrlKey) {
      e.preventDefault();
      const len = currentInput.length;
      inputRef.current?.setSelectionRange(len, len);
      return;
    }

    // ── Ctrl+W — delete word before cursor ──────────────────────────────
    if (e.key === "w" && e.ctrlKey) {
      e.preventDefault();
      tabStateRef.current = null;
      const pos = inputRef.current?.selectionStart ?? currentInput.length;
      const before = currentInput.slice(0, pos);
      const after = currentInput.slice(pos);
      const newBefore = before.replace(/\s*\S+$/, "");
      nextCursorPosRef.current = newBefore.length;
      setCurrentInput(newBefore + after);
      return;
    }

    // ── Ctrl+K — delete from cursor to end of line ──────────────────────
    if (e.key === "k" && e.ctrlKey) {
      e.preventDefault();
      tabStateRef.current = null;
      const pos = inputRef.current?.selectionStart ?? currentInput.length;
      nextCursorPosRef.current = pos;
      setCurrentInput(currentInput.slice(0, pos));
      return;
    }

    // ── Ctrl+U — delete from cursor to beginning of line ────────────────
    if (e.key === "u" && e.ctrlKey) {
      e.preventDefault();
      tabStateRef.current = null;
      const pos = inputRef.current?.selectionStart ?? currentInput.length;
      nextCursorPosRef.current = 0;
      setCurrentInput(currentInput.slice(pos));
      return;
    }

    // ── ArrowUp — history previous ──────────────────────────────────────
    if (e.key === "ArrowUp") {
      e.preventDefault();
      tabStateRef.current = null;
      if (commandHistory.length === 0) return;
      const next =
        historyIndex === -1
          ? commandHistory.length - 1
          : Math.max(0, historyIndex - 1);
      setHistoryIndex(next);
      setCurrentInput(commandHistory[next]);
      return;
    }

    // ── ArrowDown — history next ─────────────────────────────────────────
    if (e.key === "ArrowDown") {
      e.preventDefault();
      tabStateRef.current = null;
      if (historyIndex === -1) return;
      const next = historyIndex + 1;
      if (next >= commandHistory.length) {
        setHistoryIndex(-1);
        setCurrentInput("");
        return;
      }
      setHistoryIndex(next);
      setCurrentInput(commandHistory[next]);
      return;
    }

    // ── Tab — command completion with cycling ────────────────────────────
    if (e.key === "Tab") {
      e.preventDefault();

      // Continue an existing completion session (cycle to next match)
      if (tabStateRef.current) {
        const { matches, idx } = tabStateRef.current;
        if (matches.length === 0) return;
        const nextIdx = (idx + 1) % matches.length;
        tabStateRef.current.idx = nextIdx;
        setCurrentInput(`${matches[nextIdx]} `);
        return;
      }

      // Start a new completion session
      const partial = currentInput.trim();
      if (!partial) return;

      const matches = COMPLETABLE_COMMANDS.filter((cmd) =>
        cmd.startsWith(partial),
      );
      if (matches.length === 0) return;

      if (matches.length === 1) {
        setCurrentInput(`${matches[0]} `);
        return;
      }

      // Multiple matches: show them and start cycling from the first
      tabStateRef.current = { partial, matches, idx: 0 };
      appendLines([{ type: "info", content: matches.join("  ") }]);
      setCurrentInput(`${matches[0]} `);
      return;
    }

    // Reset tab state on any other key
    tabStateRef.current = null;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // External commandRequest prop (injected from outside, e.g. App Store)
  // ─────────────────────────────────────────────────────────────────────────

  useEffect(() => {
    if (!commandRequest) return;
    if (lastCommandRequestIdRef.current === commandRequest.id) return;
    lastCommandRequestIdRef.current = commandRequest.id;
    enqueueCommand(commandRequest.command);
    setCurrentInput("");
  }, [commandRequest, enqueueCommand]);

  useEffect(() => {
    if (clearSignal === 0) return;
    setLines([]);
    inputRef.current?.focus();
  }, [clearSignal]);

  // ─────────────────────────────────────────────────────────────────────────
  // Render
  // ─────────────────────────────────────────────────────────────────────────

  // "One command at a time" from the Terminal boards: the output on the dark
  // pane, and the command in its own field with a Run button.
  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col gap-2.5 select-text">
      {searchOpen && (
        <div className="flex shrink-0 items-center gap-2 rounded-[18px] bg-surface px-4 py-2 shadow-[0_1px_3px_rgba(17,19,24,0.06)]">
          <Search className="size-4 shrink-0 text-fg-2" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setSearchMatchIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape" || (e.key === "f" && (e.ctrlKey || e.metaKey))) {
                e.preventDefault();
                setSearchOpen(false);
                setSearchQuery("");
                scheduleFocusInput();
              } else if (e.key === "Enter") {
                navigateSearchMatch(e.shiftKey ? "prev" : "next");
              }
            }}
            placeholder="Search output…"
            aria-label="Search output"
            className="min-w-0 flex-1 bg-transparent text-sm font-semibold text-fg outline-none placeholder:text-fg-3"
            spellCheck={false}
          />
          {searchQuery.trim() ? (
            <span className="shrink-0 text-[12.5px] font-bold text-fg-2">
              {searchMatchLineIndices.length > 0 ? `${searchMatchIndex + 1}/${searchMatchLineIndices.length}` : "no matches"}
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => {
              setSearchOpen(false);
              setSearchQuery("");
              scheduleFocusInput();
            }}
            className="rounded-full p-1 text-fg-2 hover:bg-hover"
            aria-label="Close search"
          >
            <X className="size-4" />
          </button>
        </div>
      )}

      {/* The pane is dark in both themes, so its colours are the dark ones. */}
      <div
        ref={scrollRef}
        role="log"
        aria-label="Terminal output"
        className="min-h-0 flex-1 cursor-text overflow-y-auto rounded-[20px] bg-[#1B1C22] px-[22px] py-[18px] font-mono text-[13.5px] leading-[1.7] text-[#E6E8EE] dark:bg-[#111216] dark:text-[#D7DBE2]"
        onClick={readOnly ? undefined : focusInput}
      >
        {lines.map((line, index) => {
          const isSearchHit =
            searchQuery.trim() !== "" && line.content.toLowerCase().includes(searchQuery.toLowerCase());
          const isCurrentHit = isSearchHit && searchMatchLineIndices[searchMatchIndex] === index;
          return (
            <div
              key={index}
              data-line-index={index}
              className={`min-h-[23px] break-all whitespace-pre-wrap ${
                isCurrentHit ? "rounded bg-white/20" : isSearchHit ? "rounded bg-white/10" : ""
              } ${LINE_COLOURS[line.type]}`}
            >
              {line.type === "input" ? <span className="font-medium text-[#5ED39A]">$ </span> : null}
              {line.content}
            </div>
          );
        })}
      </div>

      {readOnly ? (
        <p className="px-1.5 text-[12.5px] font-bold text-fg-2">Read-only mode. Command input is disabled.</p>
      ) : (
        <form
          onSubmit={handleSubmit}
          className="flex h-[52px] shrink-0 items-center gap-3 rounded-[18px] bg-surface pr-2 pl-[18px] shadow-[0_1px_3px_rgba(17,19,24,0.06)]"
        >
          <span className="font-mono text-sm font-medium text-ok-ink">$</span>
          <input
            ref={inputRef}
            type="text"
            aria-label="Command"
            value={currentInput}
            onChange={(event) => {
              setCurrentInput(event.target.value);
              tabStateRef.current = null;
            }}
            onKeyDown={handleKeyDown}
            onBlur={handleInputBlur}
            className="min-w-0 flex-1 bg-transparent font-mono text-sm text-fg outline-none"
            autoFocus
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
          />
          <span className="hidden shrink-0 text-[12.5px] font-bold text-fg-2 sm:inline">↑ for the last ones</span>
          <button
            type="submit"
            disabled={!currentInput.trim()}
            className="h-[38px] shrink-0 rounded-full bg-accent-fill px-[18px] text-sm font-extrabold text-white hover:brightness-110 disabled:opacity-50"
          >
            {isExecuting ? "Running…" : "Run"}
          </button>
        </form>
      )}
    </div>
  );
}
