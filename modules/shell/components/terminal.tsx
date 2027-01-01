"use client";

import "@xterm/xterm/css/xterm.css";

import { copyText } from "@/lib/client/copy-text";
import { AppTile, HomeioIcon } from "@/components/icons/homeio-icon";
import { AlertTriangle, ChevronDownIcon, Container, Eraser } from "@/components/icons/platform-icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useWindowHeaderSlots } from "@/components/ui/window-leading-slot";
import { useDomTheme } from "@/hooks/useDomTheme";
import { cn } from "@/lib/utils";
import { useInstalledApps } from "@/modules/apps/hooks/useInstalledApps";
import { useUnmanagedContainers } from "@/modules/apps/hooks/useUnmanagedContainers";
import { CommandTerminal } from "@/modules/shell/components/command-terminal";
import { useTerminalStatus } from "@/modules/shell/hooks/useTerminalStatus";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ITheme, Terminal as XTerm } from "@xterm/xterm";

export type TerminalAttachRequest = {
  id: number;
  /** Container to open a shell in; the host shell when null. */
  container: string | null;
} | null;

/** The canvas's dark pane, a shade deeper in the dark theme; Tango colours for ANSI. */
const PANE = { light: "#1B1C22", dark: "#111216" } as const;

const TERMINAL_THEME: ITheme = {
  background: PANE.light,
  foreground: "#E6E8EE",
  cursor: "#E6E8EE",
  cursorAccent: PANE.light,
  selectionBackground: "#b5d5ff66",
  black: "#2e3436",
  red: "#cc0000",
  green: "#4e9a06",
  yellow: "#c4a000",
  blue: "#3465a4",
  magenta: "#75507b",
  cyan: "#06989a",
  white: "#d3d7cf",
  brightBlack: "#555753",
  brightRed: "#ef2929",
  brightGreen: "#8ae234",
  brightYellow: "#fce94f",
  brightBlue: "#729fcf",
  brightMagenta: "#ad7fa8",
  brightCyan: "#34e2e2",
  brightWhite: "#eeeeec",
};

const RED = "\x1b[1;31m";
const YELLOW = "\x1b[1;33m";
const RESET = "\x1b[0m";

/** Where the shell behind the socket runs; the server says so on every switch. */
export type TerminalSession = {
  container: string | null;
  user: string;
  host: string;
  shell: string;
};

type ServerControlMessage =
  | { type: "error" | "pong"; code?: string; message?: string }
  | ({ type: "session" } & TerminalSession);

/**
 * The server sends the shell's output as plain text and its own notices as
 * JSON, so anything that does not parse as one of those is terminal output.
 */
export function parseServerControlMessage(data: string): ServerControlMessage | null {
  if (!data.startsWith('{"type":')) return null;
  try {
    const parsed = JSON.parse(data) as { type?: string };
    if (parsed.type === "error" || parsed.type === "pong" || parsed.type === "session") {
      return parsed as ServerControlMessage;
    }
  } catch {
    // Shell output that happens to start like JSON.
  }
  return null;
}

export function terminalSocketUrl(location: Pick<Location, "protocol" | "host">) {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${location.host}/api/terminal`;
}

/**
 * The desktop's Terminal window (#58): a real shell on the server, the same
 * one an SSH login would give, so anything that runs in a terminal runs here.
 * Falls back to the command terminal where that is not available.
 */
export function Terminal({
  attachRequest = null,
}: {
  attachRequest?: TerminalAttachRequest;
}) {
  const statusQuery = useTerminalStatus();

  // The command terminal only takes one-off commands, so "Open in Terminal"
  // on a container shows what is in it instead of opening a shell.
  const commandRequest = useMemo(
    () =>
      attachRequest?.container
        ? {
            id: attachRequest.id,
            command: `docker exec ${attachRequest.container} /bin/sh -c "pwd && ls"`,
          }
        : null,
    [attachRequest],
  );

  if (statusQuery.isLoading) {
    return <div className="h-full w-full" />;
  }

  if (!statusQuery.data?.interactive) {
    return <BasicTerminal commandRequest={commandRequest} />;
  }

  return <InteractiveTerminal attachRequest={attachRequest} />;
}

type AttachTarget = { name: string; container: string; logo: string | null };

/** Running apps with a container to open a shell in: Homeio's own, then the rest. */
function useAttachTargets(): AttachTarget[] {
  const installed = useInstalledApps();
  const unmanaged = useUnmanagedContainers();
  return useMemo(() => {
    const own = (installed.data ?? [])
      .filter((app) => (app.status === "running" || app.status === "partial") && app.containerName)
      .map((app) => ({ name: app.name, container: app.containerName as string, logo: app.logoUrl ?? null }));
    const others = (unmanaged.data ?? [])
      .filter((container) => container.state === "running")
      .map((container) => ({ name: container.displayName ?? container.name, container: container.name, logo: container.iconUrl }));
    return [...own, ...others];
  }, [installed.data, unmanaged.data]);
}

const HEADER_BUTTON =
  "inline-flex h-[34px] shrink-0 items-center gap-2 rounded-full bg-window-control px-3.5 text-sm font-bold text-fg transition-colors hover:bg-pressed";
const ICON_BUTTON =
  "flex size-[34px] shrink-0 items-center justify-center rounded-full bg-window-control text-fg transition-colors hover:bg-pressed";

function SessionChip({ tone, children }: { tone: "ok" | "warn"; children: ReactNode }) {
  return (
    <span
      className={cn(
        "ml-1.5 inline-flex h-7 shrink-0 items-center gap-[7px] rounded-full px-3 text-[13px] font-extrabold",
        tone === "ok" ? "bg-ok-soft text-ok-ink" : "bg-warn-soft text-warn-ink",
      )}
    >
      <span className={cn("size-[7px] rounded-full", tone === "ok" ? "bg-ok" : "bg-warn")} />
      {children}
    </span>
  );
}

/** The top card: inside an app, or on the install that cannot open a live shell. */
export function TerminalBanner({ logo, icon, title, children, action }: {
  logo?: ReactNode;
  icon?: ReactNode;
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 items-center gap-3.5 rounded-[20px] bg-surface px-4 py-3 shadow-[var(--shadow-hairline)]">
      {logo ?? icon}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[15px] font-extrabold">{title}</span>
        <span className="text-[13px] font-semibold text-fg-2">{children}</span>
      </span>
      {action}
    </div>
  );
}

function InteractiveTerminal({ attachRequest }: { attachRequest: TerminalAttachRequest }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const attachRef = useRef<((container: string) => void) | null>(null);
  const detachRef = useRef<(() => void) | null>(null);
  const pendingAttachRef = useRef<string | null>(attachRequest?.container ?? null);
  const lastAttachIdRef = useRef<number | null>(attachRequest?.id ?? null);
  const [session, setSession] = useState<TerminalSession | null>(null);
  const [size, setSize] = useState<{ cols: number; rows: number } | null>(null);
  const theme = useDomTheme();
  const slots = useWindowHeaderSlots();
  const targets = useAttachTargets();
  const pane = PANE[theme];

  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;

    let disposed = false;
    let cleanup: (() => void) | null = null;

    void (async () => {
      // xterm touches `window` when it loads, so keep it out of the server bundle.
      const [{ Terminal: XTermClass }, { FitAddon }, { WebLinksAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
        import("@xterm/addon-web-links"),
      ]);
      if (disposed) return;

      const term = new XTermClass({
        cursorBlink: true,
        fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() || "ui-monospace, monospace",
        fontSize: 13.5,
        lineHeight: 1.25,
        scrollback: 10_000,
        theme: { ...TERMINAL_THEME, background: pane, cursorAccent: pane },
        allowProposedApi: false,
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.loadAddon(new WebLinksAddon());
      term.open(host);
      termRef.current = term;

      // Ctrl+C and Ctrl+V belong to the shell, as in Ubuntu's terminal:
      // copy and paste are Ctrl+Shift+C / Ctrl+Shift+V.
      term.attachCustomKeyEventHandler((event) => {
        if (event.type !== "keydown" || !event.ctrlKey || !event.shiftKey) return true;
        if (event.code === "KeyC") {
          const selection = term.getSelection();
          if (selection) void copyText(selection);
          return false;
        }
        // Leave the browser's own paste to fire; xterm reads it from there.
        return event.code !== "KeyV";
      });

      let socket: WebSocket | null = null;
      let exited = false;

      const sendResize = () => {
        setSize({ cols: term.cols, rows: term.rows });
        if (socket?.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
        }
      };

      // A hidden or minimized window has no size to fit to; the shell still
      // gets the current one, and the observer fits again once it shows.
      const fitAndResize = () => {
        if (host.isConnected && host.clientWidth > 0 && host.clientHeight > 0) {
          try {
            fit.fit();
          } catch {
            // Keep the previous size.
          }
        }
        sendResize();
      };

      const sendAttach = (container: string) => {
        if (socket?.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "attach", target: container }));
        } else {
          pendingAttachRef.current = container;
        }
      };

      const connect = () => {
        exited = false;
        socket = new WebSocket(terminalSocketUrl(window.location));

        socket.onopen = () => {
          fitAndResize();
          const pending = pendingAttachRef.current;
          pendingAttachRef.current = null;
          if (pending) sendAttach(pending);
          term.focus();
        };

        socket.onmessage = (event: MessageEvent<string>) => {
          const data = typeof event.data === "string" ? event.data : "";
          const control = parseServerControlMessage(data);
          if (!control) {
            term.write(data);
            return;
          }
          if (control.type === "session") {
            setSession({ container: control.container, user: control.user, host: control.host, shell: control.shell });
            return;
          }
          if (control.type === "error") {
            term.write(`\r\n${RED}${control.message ?? "Terminal error"}${RESET}\r\n`);
          }
        };

        socket.onclose = () => {
          if (disposed) return;
          exited = true;
          setSession(null);
          term.write(`\r\n${YELLOW}[Session ended. Press Enter to start a new one.]${RESET}\r\n`);
        };
      };

      const dataSubscription = term.onData((data) => {
        if (exited) {
          if (data === "\r") {
            term.reset();
            connect();
          }
          return;
        }
        if (socket?.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "input", data }));
        }
      });

      const resizeObserver = new ResizeObserver(() => fitAndResize());
      resizeObserver.observe(host);
      fitAndResize();
      connect();

      cleanup = () => {
        resizeObserver.disconnect();
        dataSubscription.dispose();
        socket?.close();
        termRef.current = null;
        term.dispose();
      };
      attachRef.current = sendAttach;
      detachRef.current = () => {
        if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "detach" }));
      };
    })();

    return () => {
      disposed = true;
      attachRef.current = null;
      detachRef.current = null;
      cleanup?.();
    };
    // The pane colour is read once; a theme change repaints it below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const term = termRef.current;
    if (term) term.options.theme = { ...TERMINAL_THEME, background: pane, cursorAccent: pane };
  }, [pane]);

  // "Open in Terminal" on an app: drop into a shell inside its container.
  useEffect(() => {
    if (!attachRequest || attachRequest.id === lastAttachIdRef.current) return;
    lastAttachIdRef.current = attachRequest.id;
    if (!attachRequest.container) return;
    if (attachRef.current) {
      attachRef.current(attachRequest.container);
    } else {
      pendingAttachRef.current = attachRequest.container;
    }
  }, [attachRequest]);

  const attach = useCallback((container: string) => {
    attachRef.current?.(container);
    termRef.current?.focus();
  }, []);

  const inside = session?.container ?? null;
  const app = inside ? targets.find((target) => target.container === inside) : null;
  const appName = app?.name ?? inside;

  const header = (
    <div className="flex w-full min-w-0 items-center gap-2.5">
      {session ? (
        inside ? (
          <SessionChip tone="warn">Inside {appName}</SessionChip>
        ) : (
          <SessionChip tone="ok">This server · {session.user}</SessionChip>
        )
      ) : null}
      <span className="flex-1" />
      {inside ? (
        <button type="button" className={HEADER_BUTTON} onClick={() => detachRef.current?.()}>
          Back to the server
        </button>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger className={HEADER_BUTTON} disabled={!session}>
            <HomeioIcon name="apps" size={20} />
            Open inside an app
            <ChevronDownIcon className="size-3" strokeWidth={2.8} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-[320px]">
            <DropdownMenuLabel className="text-[12.5px] font-extrabold text-fg-2">Running apps · opens a shell in its container</DropdownMenuLabel>
            {targets.length === 0 ? (
              <p className="px-2.5 py-2 text-sm font-semibold text-fg-2">No app is running.</p>
            ) : (
              targets.map((target) => (
                <DropdownMenuItem key={target.container} className="h-[46px] gap-3" onSelect={() => attach(target.container)}>
                  <AppTile src={target.logo} size={30} fallback={<Container className="size-4 text-fg-2" />} />
                  <span className="flex-1 truncate text-[14.5px] font-bold">{target.name}</span>
                  <span className="font-mono text-xs text-fg-2">{target.container}</span>
                </DropdownMenuItem>
              ))
            )}
            <DropdownMenuSeparator />
            <p className="px-2.5 pt-1 pb-2 text-[12.5px] font-semibold text-fg-2">Type exit to come back to the server.</p>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <button
        type="button"
        aria-label="Clear the screen"
        className={ICON_BUTTON}
        onClick={() => {
          termRef.current?.clear();
          termRef.current?.focus();
        }}
      >
        <Eraser className="size-4" strokeWidth={2.2} />
      </button>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5 px-3.5 pb-3.5 font-sans text-fg">
      {slots.center ? createPortal(header, slots.center) : null}
      {inside ? (
        <TerminalBanner
          logo={<AppTile src={app?.logo ?? null} size={40} fallback={<Container className="size-5 text-fg-2" />} />}
          title={`You are inside ${appName}’s container`}
        >
          Changes here are lost when {appName} is updated or reinstalled. Its data folders are kept.
        </TerminalBanner>
      ) : null}
      <div
        role="log"
        aria-label="Terminal output"
        className="min-h-0 flex-1 overflow-hidden rounded-[20px] px-[22px] py-[18px]"
        style={{ background: pane }}
        onClick={() => termRef.current?.focus()}
      >
        <div ref={containerRef} className="h-full w-full" />
      </div>
      <div className="flex shrink-0 items-center gap-4 px-1.5 text-[12.5px] font-bold text-fg-2">
        <span className="truncate">
          {session
            ? inside
              ? `Container ${inside} · type exit to come back to the server`
              : `Login shell · ${session.shell} · ${session.user} on ${session.host}`
            : "Connecting…"}
        </span>
        <span className="flex-1" />
        <span className="shrink-0">
          Ctrl+Shift+C copy · Ctrl+Shift+V paste{size ? ` · ${size.cols} × ${size.rows}` : ""}
        </span>
      </div>
    </div>
  );
}

/** The Docker image has no node-pty: commands run one at a time, said plainly. */
function BasicTerminal({ commandRequest }: { commandRequest: { id: number; command: string } | null }) {
  const slots = useWindowHeaderSlots();
  const [clearSignal, setClearSignal] = useState(0);
  return (
    <div className="flex h-full min-h-0 flex-col gap-2.5 px-3.5 pb-3.5 font-sans text-fg">
      {slots.center
        ? createPortal(
            <div className="flex w-full items-center gap-2">
              <SessionChip tone="warn">One command at a time</SessionChip>
              <span className="flex-1" />
              <button
                type="button"
                aria-label="Clear the screen"
                className={ICON_BUTTON}
                onClick={() => setClearSignal((value) => value + 1)}
              >
                <Eraser className="size-4" strokeWidth={2.2} />
              </button>
            </div>,
            slots.center,
          )
        : null}
      <TerminalBanner
        icon={
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-warn-soft text-warn-ink">
            <AlertTriangle className="size-5" strokeWidth={2.4} />
          </span>
        }
        title="The Docker image has no live shell"
      >
        Commands run one by one and show their output. Programs that need a screen, like htop or nano, need Homeio installed on the server itself.
      </TerminalBanner>
      <div className="min-h-0 flex-1">
        <CommandTerminal commandRequest={commandRequest} clearSignal={clearSignal} />
      </div>
      <div className="flex shrink-0 items-center gap-4 px-1.5 text-[12.5px] font-bold text-fg-2">
        <span>Runs in the Homeio container · each command stops after 12 s</span>
        <span className="flex-1" />
        <span>Enter to run · ↑ ↓ history</span>
      </div>
    </div>
  );
}
