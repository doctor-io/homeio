"use client";

import type { LogSource, RawLogEntry } from "@/lib/server/modules/logs/service";
import { queryKeys } from "@/lib/shared/query-keys";
import { cn } from "@/lib/utils";
import { SECONDARY_BUTTON } from "@/modules/settings/components/settings-parts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

type LogsData = { entries: RawLogEntry[]; source: LogSource; truncated: boolean; error?: string };

const REFETCH_MS = 8_000;

const SOURCES: { id: LogSource; label: string }[] = [
  { id: "homeio", label: "Homeio" },
  { id: "system", label: "System" },
  { id: "docker", label: "Docker" },
];

async function fetchLogs(source: LogSource): Promise<LogsData> {
  const response = await fetch(`/api/v1/logs?source=${source}`);
  if (!response.ok) throw new Error(`The ${source} log couldn’t be read.`);
  const json = (await response.json()) as { data: LogsData };
  return json.data;
}

export function useLogs(source: LogSource, refetch = true) {
  return useQuery({
    queryKey: queryKeys.logs(source),
    queryFn: () => fetchLogs(source),
    refetchInterval: refetch ? REFETCH_MS : false,
    staleTime: REFETCH_MS / 2,
  });
}

/** "14:30:02 homeio   auto-heal: restarting vaultwarden", like the canvas. */
export function formatLogLine(entry: RawLogEntry, source: LogSource) {
  if (source !== "homeio" || !entry.timestamp) return entry.raw;
  const date = new Date(entry.timestamp);
  const time = Number.isNaN(date.getTime())
    ? entry.timestamp.slice(11, 19)
    : date.toLocaleTimeString(undefined, { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const what = [entry.action, entry.message].filter(Boolean).join(": ") || entry.raw;
  const error = entry.error?.message ? ` (${entry.error.message})` : "";
  return `${time} ${(entry.layer ?? "homeio").padEnd(8)} ${what}${error}`;
}

function tone(entry: RawLogEntry) {
  if (entry.level === "error" || /\b(error|failed|failure|crit|emerg)\b/i.test(entry.raw)) return "text-[#FF8A84]";
  if (entry.level === "warn" || /\bwarn(ing)?\b/i.test(entry.raw)) return "text-[#F5C979]";
  return "text-[#D8DBE0]";
}

/** Homeio's, the system's and Docker's logs, following the end while it is in view. */
export function LogsViewer() {
  const [source, setSource] = useState<LogSource>("homeio");
  const [follow, setFollow] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);
  const { data, isFetching, error, dataUpdatedAt } = useLogs(source);

  useEffect(() => {
    if (follow && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [dataUpdatedAt, follow, source]);

  function download() {
    if (!data?.entries.length) return;
    const url = URL.createObjectURL(new Blob([data.entries.map((entry) => entry.raw).join("\n")], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `homeio-${source}-logs.txt`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Log" className="flex gap-0.5 rounded-[20px] bg-window-control p-1">
          {SOURCES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={source === entry.id}
              onClick={() => setSource(entry.id)}
              className={cn(
                "h-8 rounded-2xl px-4 text-sm",
                source === entry.id ? "bg-surface font-extrabold shadow-[0_1px_3px_rgba(17,19,24,0.12)]" : "font-semibold hover:bg-hover",
              )}
            >
              {entry.label}
            </button>
          ))}
        </div>
        <span className="flex-1 text-[13px] font-semibold text-fg-2">
          {isFetching ? "Reading…" : data?.truncated ? "Last 500 lines" : data ? `${data.entries.length} lines` : null}
        </span>
        <button type="button" className={cn(SECONDARY_BUTTON, "h-[34px] px-3.5 text-[13px]")} disabled={!data?.entries.length} onClick={download}>
          Download
        </button>
      </div>
      <div
        ref={scroller}
        onScroll={(event) => {
          const element = event.currentTarget;
          setFollow(element.scrollHeight - element.scrollTop - element.clientHeight < 40);
        }}
        className="h-[52vh] overflow-y-auto rounded-[14px] bg-[#1B1C22] px-3.5 py-3 font-mono text-xs leading-[1.7]"
      >
        {error ? (
          <p className="text-[#F5C979]">{error instanceof Error ? error.message : "The log couldn’t be read."}</p>
        ) : data?.error ? (
          <p className="text-[#F5C979]">{data.error}</p>
        ) : !data || data.entries.length === 0 ? (
          <p className="text-[#A9AEB8]">{isFetching ? "Reading the log…" : "Nothing in this log yet."}</p>
        ) : (
          data.entries.map((entry, index) => (
            <div key={index} className={cn("break-all whitespace-pre-wrap", tone(entry))}>
              {formatLogLine(entry, source)}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
