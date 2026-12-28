"use client";

import { RefreshCw } from "lucide-react";
import { StatusChip } from "@/components/ui/status-chip";
import type { BootHistorySnapshot } from "@/lib/shared/contracts/system";
import { cn } from "@/lib/utils";
import { CARD, PageTitle } from "@/modules/system/components/monitor/monitor-parts";
import { useBootHistory } from "@/modules/system/hooks/useBootHistory";

function duration(seconds: number | null | undefined) {
  if (seconds == null) return "—";
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor(seconds / 3_600) % 24;
  const minutes = Math.floor(seconds / 60) % 60;
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  if (minutes) return `${minutes}m ${seconds % 60}s`;
  return `${seconds}s`;
}

function dateTime(value: string | null | undefined) {
  return value ? new Date(value).toLocaleString(undefined, {
    month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  }) : "—";
}

const messages: Record<NonNullable<BootHistorySnapshot["reason"]>, string> = {
  demo: "Boot history is unavailable in demo mode.",
  container: "Host boot history is unavailable in a container installation.",
  unsupported: "Boot history is available on native Linux installations with a system journal.",
  journal_unavailable: "The system journal could not be read. Check journal availability and Homeio’s read permissions.",
  no_records: "No boot sessions were found in the retained journal. This does not mean the server has never restarted.",
  partial_records: "Some boot history may be missing or could not be verified. Only readable, retained records are shown.",
};

const columns = "@4xl/monitor:grid-cols-[minmax(116px,0.8fr)_minmax(0,1.45fr)_minmax(0,1.45fr)_minmax(94px,0.7fr)]";

function Summary({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className={cn(CARD, "flex min-w-0 flex-col gap-2 p-5")}>
      <span className="text-sm font-bold text-fg-2">{label}</span>
      <span className="break-words text-[22px] font-extrabold tracking-tight tabular-nums">{value}</span>
      <span className="text-xs font-semibold text-fg-3">{detail}</span>
    </div>
  );
}

export function MonitorBootHistory() {
  const history = useBootHistory();
  const data = history.data;
  const sessions = data?.sessions ?? [];
  return (
    <>
      <PageTitle title="Boot & restart history" subtitle="Recorded boot sessions from the local system journal">
        <button
          type="button"
          onClick={() => void history.refetch()}
          disabled={history.isFetching}
          className={cn(CARD, "inline-flex h-10 items-center gap-2 px-4 text-sm font-bold hover:bg-hover disabled:opacity-60")}
        >
          <RefreshCw size={16} aria-hidden className={history.isFetching ? "animate-spin" : undefined} />
          {history.isFetching ? "Refreshing…" : "Refresh"}
        </button>
      </PageTitle>
      <div className="grid shrink-0 grid-cols-1 gap-3 @2xl/monitor:grid-cols-3">
        <Summary label="Current uptime" value={duration(data?.uptimeSeconds)} detail="At last refresh" />
        <Summary label="Last boot" value={dateTime(data?.estimatedBootAt)} detail="Estimated from uptime" />
        <Summary label="Recorded boots" value={sessions.length ? String(sessions.length) : "—"} detail={`Up to ${data?.limit ?? 30} retained sessions`} />
      </div>
      {history.isError ? (
        <div role="alert" className={cn(CARD, "shrink-0 p-4 text-sm font-semibold text-fg-2")}>
          {data ? "Could not refresh boot history. Showing the last result." : "Could not load boot history. Try refreshing."}
        </div>
      ) : null}
      {data?.reason ? (
        <div role="status" className={cn(CARD, "flex shrink-0 flex-wrap items-center gap-3 p-4 text-sm font-semibold text-fg-2")}>
          <StatusChip tone={data.status === "partial" ? "warn" : "neutral"}>{data.status === "partial" ? "Partial history" : "Unavailable"}</StatusChip>
          <span className="min-w-[min(100%,220px)] flex-1">{messages[data.reason]}</span>
        </div>
      ) : null}
      <section aria-label="Retained boot sessions" className={cn(CARD, "shrink-0 overflow-hidden")}>
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4">
          <h2 className="text-lg font-extrabold">Boot sessions</h2>
          {data ? <span className="text-xs font-semibold text-fg-3">Checked {dateTime(data.checkedAt)}</span> : null}
        </div>
        {sessions.length ? (
          <>
            <div aria-hidden className={cn("hidden gap-4 border-t border-line bg-surface-2 px-5 py-3 text-xs font-bold text-fg-2 @4xl/monitor:grid", columns)}>
              <span>Session</span><span>First recorded activity</span><span>Last recorded activity</span><span>Observed span</span>
            </div>
            <ul className="divide-y divide-line border-t border-line">
              {sessions.map((session, index) => (
                <li key={`${session.firstRecordedAt}:${index}`} className={cn("grid gap-3 px-5 py-4 text-sm font-semibold @4xl/monitor:items-center @4xl/monitor:gap-4", columns)}>
                  <div>
                    <StatusChip tone={session.status === "current" ? "ok" : "neutral"}>
                      {session.status === "current" ? "Current" : session.status === "previous" ? "Previous" : "Unverified"}
                    </StatusChip>
                  </div>
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-xs text-fg-3 @4xl/monitor:sr-only">First recorded activity</span>
                    <time dateTime={session.firstRecordedAt}>{dateTime(session.firstRecordedAt)}</time>
                  </div>
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="text-xs text-fg-3 @4xl/monitor:sr-only">Last recorded activity</span>
                    <time dateTime={session.lastRecordedAt}>{dateTime(session.lastRecordedAt)}</time>
                  </div>
                  <div className="flex flex-col gap-1">
                    <span className="text-xs text-fg-3 @4xl/monitor:sr-only">Observed span</span>
                    <span className="tabular-nums">{duration(session.observedSeconds)}</span>
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <div className="border-t border-line p-5 text-sm font-semibold text-fg-2" role="status">
            {history.isPending ? "Reading boot history…" : "No boot sessions to display."}
          </div>
        )}
        <div className="border-t border-line px-5 py-4 text-xs leading-relaxed font-semibold text-fg-2">
          Journal timestamps describe retained activity, not exact shutdown times or restart causes. History depends on journal retention and permissions.
        </div>
      </section>
    </>
  );
}
