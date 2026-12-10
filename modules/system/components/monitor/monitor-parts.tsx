"use client";

import { AppTile, HomeioIcon } from "@/components/icons/homeio-icon";
import { StatusChip } from "@/components/ui/status-chip";
import type { MetricsHistoryRange } from "@/lib/shared/contracts/system";
import { cn } from "@/lib/utils";
import type { MonitorRow } from "@/modules/system/components/monitor/monitor-model";

export const CARD = "rounded-[22px] bg-surface shadow-[var(--shadow-hairline)]";

const RANGES: { id: MetricsHistoryRange; label: string }[] = [
  { id: "15m", label: "15 min" },
  { id: "1h", label: "1 h" },
  { id: "24h", label: "24 h" },
];

export function rangeLabel(range: MetricsHistoryRange) {
  return range === "15m" ? "last 15 minutes" : range === "1h" ? "last hour" : "last 24 hours";
}

/** 15 min · 1 h · 24 h, the chosen one inked in. */
export function RangeSwitch({ range, onChange }: { range: MetricsHistoryRange; onChange: (range: MetricsHistoryRange) => void }) {
  return (
    <div role="group" aria-label="Range" className={cn(CARD, "flex shrink-0 gap-0.5 rounded-[20px] p-1")}>
      {RANGES.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={range === option.id}
          onClick={() => onChange(option.id)}
          className={cn(
            "h-8 rounded-2xl px-3.5 text-[13px]",
            range === option.id ? "bg-fg font-extrabold text-bg" : "font-bold text-fg hover:bg-hover",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** An app's logo on its small white squircle; the Apps glyph for a bare container. */
export function RowLogo({ row, size = 34 }: { row: Pick<MonitorRow, "logoUrl">; size?: number }) {
  if (!row.logoUrl) return <HomeioIcon name="containers" size={size} lift />;
  return <AppTile src={row.logoUrl} size={size} lift fallback={<HomeioIcon name="apps" size={Math.round(size * 0.65)} />} />;
}

export function RowStatus({ row }: { row: Pick<MonitorRow, "status"> }) {
  return (
    <StatusChip tone={row.status.tone} pulse={row.status.tone === "ok"} className="h-7 px-3">
      {row.status.label}
    </StatusChip>
  );
}

export function PageTitle({ title, subtitle, children }: { title: string; subtitle?: string; children?: React.ReactNode }) {
  return (
    <div className="flex shrink-0 flex-wrap items-end gap-4">
      <div className="flex min-w-[min(100%,260px)] flex-1 flex-col gap-1">
        <h1 className="text-[32px] leading-tight font-extrabold tracking-[-0.02em]">{title}</h1>
        {subtitle ? <span className="text-[15px] font-semibold text-fg-2">{subtitle}</span> : null}
      </div>
      {children}
    </div>
  );
}
