"use client";

import { StatusChip } from "@/components/ui/status-chip";
import type { BootHistorySnapshot } from "@/lib/shared/contracts/system";
import { cn } from "@/lib/utils";
import { CARD } from "@/modules/system/components/monitor/monitor-parts";
import { useBootHistory } from "@/modules/system/hooks/useBootHistory";

function duration(seconds: number | null | undefined) {
  if (seconds == null) return "—";
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor(seconds / 3_600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  if (days) return `${days} d ${hours} h`;
  if (hours) return `${hours} h ${minutes} min`;
  return minutes ? `${minutes} min` : `${Math.round(seconds)} s`;
}

function dateTime(value: string | null | undefined) {
  return value ? new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";
}

const messages: Record<NonNullable<BootHistorySnapshot["reason"]>, string> = {
  demo: "Boot history isn’t shown in the demo.",
  container: "Homeio runs in a container here, so it can’t see when the server started.",
  unsupported: "Boot history needs Homeio installed directly on a Linux server that uses systemd.",
  journal_unavailable: "Homeio couldn’t read the system journal.",
  no_records: "The system journal has no start recorded yet.",
  partial_records: "Some starts couldn’t be read, so this list may be incomplete.",
};

const STATES = { current: "Current", previous: "Previous", unknown: "Unverified" } as const;
const COLUMNS = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 @2xl/monitor:grid-cols-[minmax(0,1.4fr)_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,0.8fr)]";

export function MonitorBootHistory() {
  const history = useBootHistory();
  const data = history.data;
  const sessions = data?.sessions ?? [];
  const cards = [
    ["Up for", duration(data?.uptimeSeconds)],
    ["Last started", dateTime(data?.estimatedBootAt)],
    ["Starts recorded", sessions.length ? String(sessions.length) : "—"],
  ];
  return (
    <>
      <h1 className="shrink-0 text-[32px] leading-tight font-extrabold tracking-[-0.02em]">Boot history</h1>
      <div className="grid shrink-0 grid-cols-1 gap-3 @2xl/monitor:grid-cols-3">
        {cards.map(([label, value]) => (
          <div key={label} className={cn(CARD, "flex min-w-0 flex-col gap-1 px-[18px] py-4")}>
            <span className="text-sm font-bold text-fg-2">{label}</span>
            <span className="text-[26px] leading-tight font-extrabold tracking-[-0.02em] tabular-nums">{value}</span>
          </div>
        ))}
      </div>
      {history.isError ? <p role="alert" className={cn(CARD, "shrink-0 px-[18px] py-4 text-sm font-semibold text-danger-ink")}>Homeio couldn’t refresh the boot history.</p> : null}
      {data?.reason ? <p role="status" className={cn(CARD, "shrink-0 px-[18px] py-4 text-sm font-semibold text-fg-2")}>{messages[data.reason]}</p> : null}
      {history.isPending ? <p role="status" className="text-sm font-semibold text-fg-2">Reading the system journal…</p> : null}
      {sessions.length ? (
        <>
          <section aria-label="Starts" className={cn(CARD, "flex shrink-0 flex-col px-[18px] py-1")}>
            <div aria-hidden className={cn(COLUMNS, "hidden h-[42px] border-b border-line text-[13px] font-bold text-fg-2 @2xl/monitor:grid")}>
              <span>Started</span><span>Last activity</span><span>Ran for</span><span>Session</span>
            </div>
            <ul>
              {sessions.map((session, index) => (
                <li key={`${session.firstRecordedAt}:${index}`} className={cn(COLUMNS, "min-h-[54px] py-2 text-[15px] font-semibold tabular-nums @2xl/monitor:py-0")}>
                  <time dateTime={session.firstRecordedAt} className="font-bold">{dateTime(session.firstRecordedAt)}</time>
                  <span className="hidden @2xl/monitor:block">{session.status === "current" ? "Now" : dateTime(session.lastRecordedAt)}</span>
                  <span className="row-start-2 text-[13px] text-fg-2 @2xl/monitor:row-start-auto @2xl/monitor:text-[15px] @2xl/monitor:text-fg">{duration(session.observedSeconds)}</span>
                  <span className="row-span-2 @2xl/monitor:row-span-1">
                    <StatusChip tone={session.status === "current" ? "ok" : "neutral"} pulse={session.status === "current"} className="h-7 px-3">{STATES[session.status]}</StatusChip>
                  </span>
                </li>
              ))}
            </ul>
          </section>
          <p className="shrink-0 text-[13px] font-semibold text-fg-2">Read from the system journal. Older starts disappear when the journal is cleaned up.</p>
        </>
      ) : null}
    </>
  );
}
