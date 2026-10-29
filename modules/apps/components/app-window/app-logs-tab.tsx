"use client";

import { AppTile, HomeioIcon } from "@/components/icons/homeio-icon";
import { Search, X } from "@/components/icons/platform-icons";
import { cn } from "@/lib/utils";
import { useAppLogs, type AppLogLine } from "@/modules/apps/components/app-window/app-window-hooks";
import type { AppWindowData } from "@/modules/apps/components/app-window/app-window-model";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";

// "Live app logs" from the system tools boards: levels you can filter, a
// search that marks what it finds, and the log following new lines.

export type LogLevel = "error" | "warn" | "info" | "debug";

const LEVEL_WORDS: [RegExp, LogLevel][] = [
  [/\b(?:ERROR|ERR|FATAL|CRIT(?:ICAL)?|PANIC|EMERG)\b/i, "error"],
  [/\bWARN(?:ING)?\b/i, "warn"],
  [/\b(?:DEBUG|TRACE|VERBOSE|DBG)\b/i, "debug"],
  [/\b(?:INFO|NOTICE)\b/i, "info"],
];

/** The level a line names first; a line that names none counts as info. */
export function levelOf(line: Pick<AppLogLine, "message" | "stream">): LogLevel {
  let best: { at: number; level: LogLevel } | null = null;
  for (const [pattern, level] of LEVEL_WORDS) {
    const match = pattern.exec(line.message);
    if (match && (!best || match.index < best.at)) best = { at: match.index, level };
  }
  return best?.level ?? "info";
}

const FILTERS: { id: LogLevel | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "error", label: "Errors" },
  { id: "warn", label: "Warnings" },
  { id: "info", label: "Info" },
  { id: "debug", label: "Debug" },
];

const BADGE: Record<LogLevel, string> = {
  error: "bg-danger-soft text-danger-ink",
  warn: "bg-warn-soft text-warn-ink",
  info: "bg-accent-soft text-accent-ink",
  debug: "bg-surface-2 text-fg-2",
};

function Marked({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const parts = text.split(new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "ig"));
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <mark key={index} className="rounded-[3px] bg-[#FDE68A] px-0.5 text-[#111318]">
            {part}
          </mark>
        ) : (
          <Fragment key={index}>{part}</Fragment>
        ),
      )}
    </>
  );
}

function download(name: string, lines: AppLogLine[]) {
  const text = lines.map((line) => `${line.time} ${line.message}`).join("\n");
  const url = URL.createObjectURL(new Blob([`${text}\n`], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-logs.txt`;
  link.click();
  URL.revokeObjectURL(url);
}

/** Also shown alone for a container Homeio did not deploy, which has no other tabs. */
export function AppLogsTab({ data }: { data: Pick<AppWindowData, "appId" | "containerName" | "logoUrl" | "name"> }) {
  const logs = useAppLogs(data.appId, data.containerName, true);
  const [filter, setFilter] = useState<LogLevel | "all">("all");
  const [query, setQuery] = useState("");
  // Paused keeps what was on screen; the stream keeps reading underneath.
  const [paused, setPaused] = useState<AppLogLine[] | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);

  const shown = paused ?? logs.lines;
  const leveled = useMemo(() => shown.map((line) => ({ line, level: levelOf(line) })), [shown]);
  const counts = useMemo(() => {
    const result = { all: leveled.length, error: 0, warn: 0, info: 0, debug: 0 };
    for (const entry of leveled) result[entry.level] += 1;
    return result;
  }, [leveled]);
  const needle = query.trim();
  const visible = leveled.filter(
    (entry) => (filter === "all" || entry.level === filter) && (!needle || entry.line.message.toLowerCase().includes(needle.toLowerCase())),
  );
  const matches = needle ? visible.length : null;

  useEffect(() => {
    const element = scrollRef.current;
    if (element && followRef.current && !paused) element.scrollTop = element.scrollHeight;
  }, [visible.length, paused]);

  const live = logs.state === "live" && !paused;
  const status = paused ? "Paused" : logs.state === "live" ? "Live" : logs.state === "connecting" ? "Connecting…" : logs.state === "ended" ? "Stopped" : "Offline";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3.5 px-5 py-[18px]">
      <div className="flex flex-wrap items-center gap-3.5">
        <AppTile src={data.logoUrl} size={52} fallback={<HomeioIcon name="apps" size={34} />} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h1 className="truncate text-[32px] leading-tight font-extrabold tracking-[-0.02em]">{data.name} logs</h1>
          <span className="truncate text-sm font-semibold text-fg-2">
            {data.containerName ? `Container ${data.containerName}` : "No container to read from"}
          </span>
        </div>
        <span
          className={cn(
            "flex h-7 items-center gap-1.5 rounded-full px-3 text-[13px] font-extrabold whitespace-nowrap",
            live ? "bg-ok-soft text-ok-ink" : "bg-surface-2 text-fg-2",
          )}
        >
          {live ? <span className="animate-homeio-pulse size-[7px] rounded-full bg-ok" /> : null}
          {status}
        </span>
        <button
          type="button"
          onClick={() => setPaused((current) => (current ? null : logs.lines))}
          disabled={!data.containerName}
          className="h-11 rounded-full bg-surface-2 px-5 text-[15px] font-bold hover:bg-surface-3 disabled:opacity-50"
        >
          {paused ? "Resume" : "Pause"}
        </button>
        <button
          type="button"
          onClick={() => download(data.name, shown)}
          disabled={shown.length === 0}
          className="h-11 rounded-full bg-surface-2 px-5 text-[15px] font-bold hover:bg-surface-3 disabled:opacity-50"
        >
          Download
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={filter === item.id}
            onClick={() => setFilter(item.id)}
            className={cn(
              "flex h-[34px] items-center gap-1.5 rounded-full px-3.5 text-[13px] font-extrabold shadow-[var(--shadow-hairline)]",
              filter === item.id ? "bg-fg text-bg" : "bg-surface text-fg hover:bg-surface-2",
            )}
          >
            {item.label}
            <span className="opacity-60">{counts[item.id]}</span>
          </button>
        ))}
        <span className="flex-1" />
        <label className="flex h-10 w-full items-center gap-2.5 rounded-full bg-surface px-3.5 text-fg-2 shadow-[var(--shadow-hairline)] sm:w-[320px]">
          <Search className="size-4 shrink-0" strokeWidth={2.4} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search the log"
            aria-label="Search the log"
            className="min-w-0 flex-1 bg-transparent text-sm font-bold text-fg outline-none placeholder:font-semibold placeholder:text-fg-3"
          />
          {matches !== null ? (
            <span className="shrink-0 text-xs font-bold">
              {matches} {matches === 1 ? "match" : "matches"}
            </span>
          ) : null}
          {query ? (
            <button type="button" aria-label="Clear the search" onClick={() => setQuery("")} className="shrink-0 hover:text-fg">
              <X className="size-4" />
            </button>
          ) : null}
        </label>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[20px] bg-surface p-2 shadow-[var(--shadow-hairline)]">
        <div
          ref={scrollRef}
          role="log"
          aria-label={`${data.name} log`}
          onScroll={(event) => {
            const element = event.currentTarget;
            followRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
          }}
          className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto"
        >
          {visible.length === 0 ? (
            <p className="px-3.5 py-3 text-sm font-semibold text-fg-2">
              {!data.containerName
                ? "This app has no container to read from."
                : logs.error && shown.length === 0
                  ? logs.error
                  : shown.length === 0
                    ? logs.state === "connecting"
                      ? "Waiting for the first lines…"
                      : "Nothing written yet."
                    : "No line matches."}
            </p>
          ) : (
            visible.map(({ line, level }) => (
              <div
                key={line.id}
                className={cn(
                  "grid min-h-[34px] grid-cols-[110px_70px_minmax(0,1fr)] items-center gap-3 rounded-[10px] px-3.5 font-mono text-[13px]",
                  level === "error" && "bg-danger-soft/60",
                )}
              >
                <span className="text-fg-2 tabular-nums">{line.time}</span>
                <span className={cn("flex h-5 items-center justify-self-start rounded-md px-[7px] font-sans text-[11px] font-extrabold", BADGE[level])}>
                  {level.toUpperCase()}
                </span>
                <span className="break-words whitespace-pre-wrap text-fg">
                  <Marked text={line.message} query={needle} />
                </span>
              </div>
            ))
          )}
        </div>
        {live ? (
          <span className="mt-1.5 flex h-8 items-center gap-2 self-center rounded-full bg-surface-2 px-3.5 text-[13px] font-extrabold text-fg-2">
            <span className="animate-homeio-pulse size-[7px] rounded-full bg-ok" />
            Following new lines
          </span>
        ) : null}
      </div>
    </div>
  );
}
