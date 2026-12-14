"use client";

import { useEffect, useRef, useState } from "react";
import type {
  ServerConnectionPhase,
  ServerRuntime,
} from "@/modules/shell/hooks/useServerConnection";

// After this long, restarting Homeio by hand is worth mentioning. Earlier it
// would only worry people during an ordinary restart.
const LONG_WAIT_MS = 45_000;

const RESTART_COMMANDS: Record<Exclude<ServerRuntime, null>, { label: string; command: string }> = {
  host: { label: "Installed with the install script", command: "sudo systemctl restart home-server" },
  docker: { label: "Running in Docker", command: "docker restart homeio" },
};

type ConnectionLostScreenProps = {
  phase: Exclude<ServerConnectionPhase, "online">;
  isBrowserOffline: boolean;
  lostSince: number | null;
  serverRestarted: boolean;
  runtime: ServerRuntime;
  logoSrc: string;
  onCheckNow: () => void;
};

function formatDuration(ms: number) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

// The icon set loads its images from the server, which is exactly what is
// missing here, so these few glyphs are drawn inline.
function CheckGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" aria-hidden className={className}>
      <path d="M5 10.5l3.2 3.2L15 6.8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function WifiOffGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" aria-hidden className={className}>
      <path
        d="M3 3l14 14M8.4 8.2A8 8 0 0 0 4.3 10.3M1.8 7.6a11.5 11.5 0 0 1 3.3-2.1M11.9 5.1a11.5 11.5 0 0 1 6.3 2.5M14.6 11.1a8 8 0 0 0-1.5-1M7.2 13.2a4 4 0 0 1 5.3-.3M10 16.3h.01"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function CopyGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" aria-hidden className={className}>
      <rect x="7" y="7" width="9.5" height="9.5" rx="2" stroke="currentColor" strokeWidth="1.5" />
      <path d="M13 4.5A1.5 1.5 0 0 0 11.5 3H5a2 2 0 0 0-2 2v6.5A1.5 1.5 0 0 0 4.5 13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function copyWithSelection(text: string) {
  const field = document.createElement("textarea");
  field.value = text;
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.appendChild(field);
  field.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    document.body.removeChild(field);
  }
}

// navigator.clipboard is missing on plain http (how Homeio is often opened on
// the LAN) and some browsers refuse it outright, so fall back to the older
// copy command before giving up.
export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyWithSelection(text);
  }
}

function RestartCommand({ label, command }: { label: string; command: string }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle");
  const commandRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (copyState !== "copied") return;
    const timer = setTimeout(() => setCopyState("idle"), 1_800);
    return () => clearTimeout(timer);
  }, [copyState]);

  const copy = async () => {
    if (await copyText(command)) {
      setCopyState("copied");
      return;
    }
    // Leave the command selected so a plain Ctrl/Cmd+C still works.
    const node = commandRef.current;
    const selection = window.getSelection();
    if (node && selection) {
      const range = document.createRange();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    setCopyState("manual");
  };

  return (
    <div className="text-left">
      <p className="mb-1.5 text-[13px] font-bold text-fg-2">{label}</p>
      <div className="flex items-center gap-2 rounded-[14px] bg-[#1b1c22] py-1.5 pr-1.5 pl-3 dark:bg-[#0e0f12]">
        <code className="min-w-0 flex-1 truncate font-mono text-[13px] text-[#e6e8ee]">
          <span className="select-none text-[#a9aeb8]">$ </span>
          <span ref={commandRef}>{command}</span>
        </code>
        <button
          type="button"
          onClick={() => void copy()}
          className="inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-bold text-[#e6e8ee] transition hover:bg-white/10"
          aria-label={`Copy ${command}`}
        >
          {copyState === "copied" ? (
            <CheckGlyph className="size-3.5 text-ok" />
          ) : (
            <CopyGlyph className="size-3.5" />
          )}
          {copyState === "copied" ? "Copied" : "Copy"}
        </button>
      </div>
      {copyState === "manual" ? (
        <p className="mt-1.5 text-xs font-semibold text-fg-2" role="status">
          Your browser blocked copying. The command is selected — press Ctrl+C (⌘C on a Mac).
        </p>
      ) : null}
    </div>
  );
}

function getCopy(
  phase: ConnectionLostScreenProps["phase"],
  isBrowserOffline: boolean,
  isLongWait: boolean,
  serverRestarted: boolean,
) {
  if (phase === "restored") {
    return serverRestarted
      ? { title: "Homeio is back", body: "The server restarted. Loading the latest version for you…" }
      : { title: "Back online", body: "Reconnected to Homeio. Everything is where you left it." };
  }
  if (isBrowserOffline) {
    return {
      title: "You're offline",
      body: "This device lost its network connection. Homeio will pick up where you left off as soon as you're back online.",
    };
  }
  if (isLongWait) {
    return {
      title: "Homeio is still unreachable",
      body: "This is taking longer than a normal restart. Homeio keeps trying in the background, and you can also restart it yourself.",
    };
  }
  return {
    title: "Reconnecting to Homeio…",
    body: "The server stopped answering — it may be restarting or updating. Your apps and files are safe, and this page reconnects on its own.",
  };
}

export function ConnectionLostScreen({
  phase,
  isBrowserOffline,
  lostSince,
  serverRestarted,
  runtime,
  logoSrc,
  onCheckNow,
}: ConnectionLostScreenProps) {
  const [now, setNow] = useState(() => Date.now());
  const [showHelp, setShowHelp] = useState(false);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const restored = phase === "restored";
  const elapsedMs = lostSince ? now - lostSince : 0;
  const isLongWait = !restored && !isBrowserOffline && elapsedMs >= LONG_WAIT_MS;
  const copy = getCopy(phase, isBrowserOffline, isLongWait, serverRestarted);
  const commands = runtime ? [RESTART_COMMANDS[runtime]] : [RESTART_COMMANDS.host, RESTART_COMMANDS.docker];

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="connection-lost-title"
      aria-describedby="connection-lost-body"
      // The desktop stays underneath, blurred, so nothing seems to vanish. The
      // blur sits on this element: on a child, the fading parent would cut it
      // off from the desktop and nothing would be blurred.
      className="animate-homeio-connection-fade-in fixed inset-0 z-[100000] overflow-y-auto bg-scrim homeio-fullscreen-scrim font-sans text-fg backdrop-blur-[24px] backdrop-saturate-[1.4]"
      data-testid="connection-lost-screen"
    >
      <div className="flex min-h-full items-center justify-center px-4 py-12">
        <section className="animate-homeio-in flex w-full max-w-[480px] flex-col items-center gap-4 rounded-[32px] border border-window-edge bg-window-glass px-9 pt-9 pb-7 text-center shadow-[var(--shadow-panel)] backdrop-blur-[40px] backdrop-saturate-[1.8]">
          <span className="relative flex size-24 items-center justify-center">
            <span
              aria-hidden
              className={`absolute inset-0 rounded-full border-2 ${
                restored ? "border-ok/30" : isBrowserOffline ? "border-warn/30" : "border-accent-fill/20"
              }`}
            />
            <span
              aria-hidden
              className={`absolute inset-3.5 rounded-full border-2 ${
                restored ? "border-ok/45" : isBrowserOffline ? "border-warn/45" : "border-accent-fill/35"
              }`}
            />
            {!restored
              ? [0, 1.2].map((delay) => (
                  <span
                    key={delay}
                    aria-hidden
                    className={`animate-homeio-signal-ripple absolute inset-0 rounded-full border ${
                      isBrowserOffline ? "border-warn/40" : "border-accent-fill/40"
                    }`}
                    style={{ animationDelay: `${delay}s` }}
                  />
                ))
              : null}
            {/* eslint-disable-next-line @next/next/no-img-element -- a blob URL, fetched before the server went away */}
            <img
              src={logoSrc}
              alt=""
              width={58}
              height={58}
              className={restored ? "" : "animate-homeio-float"}
            />
            {restored || isBrowserOffline ? (
              <span
                aria-hidden
                className={`animate-homeio-badge-pop absolute right-1 bottom-1 flex size-8 items-center justify-center rounded-full border-[3px] border-surface text-white ${
                  restored ? "bg-ok" : "bg-warn"
                }`}
              >
                {restored ? <CheckGlyph className="size-4" /> : <WifiOffGlyph className="size-4" />}
              </span>
            ) : null}
          </span>

          <div className="flex flex-col gap-1.5">
            <h1
              id="connection-lost-title"
              className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]"
              aria-live="polite"
            >
              {copy.title}
            </h1>
            <p id="connection-lost-body" className="text-[15px] font-medium text-fg-2">
              {copy.body}
            </p>
            {!restored && lostSince ? (
              <p className="text-[13px] font-semibold text-fg-3 tabular-nums">
                {/* No countdown to the next check: with a try every two
                    seconds it only loops 3, 2, 1 and reads as a glitch. */}
                Offline for {formatDuration(elapsedMs)} · reconnecting automatically
              </p>
            ) : null}
          </div>

          {!restored ? (
            <>
              <div
                role="progressbar"
                aria-label="Reconnecting"
                className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3"
              >
                <div className="animate-homeio-slide h-1.5 w-2/5 rounded-full bg-accent-fill" />
              </div>
              <div className="mt-1 flex flex-wrap justify-center gap-2.5">
                <button
                  type="button"
                  onClick={onCheckNow}
                  className="h-11 rounded-full bg-accent-fill px-6 text-[15px] font-extrabold text-white transition-colors hover:bg-accent-hover"
                >
                  Try now
                </button>
                {!isLongWait && !isBrowserOffline ? (
                  <button
                    type="button"
                    onClick={() => setShowHelp((value) => !value)}
                    aria-expanded={showHelp}
                    className="h-11 rounded-full bg-surface-2 px-5 text-[15px] font-bold text-fg transition-colors hover:bg-surface-3"
                  >
                    What to check
                  </button>
                ) : null}
              </div>
            </>
          ) : null}

          {(isLongWait || showHelp) && !restored ? (
            <div className="animate-homeio-in flex w-full flex-col gap-3 rounded-[20px] bg-bg p-4 text-left">
              <p className="text-[15px] font-extrabold">Restart Homeio on the server</p>
              {commands.map((entry) => (
                <RestartCommand key={entry.command} label={entry.label} command={entry.command} />
              ))}
              <p className="text-[13px] font-medium text-fg-2">
                If the server itself doesn&apos;t respond, check that the machine is powered on
                and connected to your network.
              </p>
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}
