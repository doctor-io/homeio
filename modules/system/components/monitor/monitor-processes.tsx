"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { cn } from "@/lib/utils";
import type { HostProcess, HostProcessList } from "@/lib/shared/contracts/system";
import { formatMemory } from "@/modules/system/components/monitor/monitor-model";
import { CARD } from "@/modules/system/components/monitor/monitor-parts";
import { useState } from "react";

const COLUMNS = "grid-cols-[2fr_1fr_0.8fr_0.9fr_1fr_0.8fr] gap-x-3";

function stateLabel(state: string | null) {
  if (!state) return "—";
  return state.charAt(0).toUpperCase() + state.slice(1);
}

function Details({ process }: { process: HostProcess }) {
  const facts = [
    { k: "PID", v: String(process.pid) },
    { k: "User", v: process.user },
    { k: "State", v: stateLabel(process.state) },
    { k: "CPU", v: `${process.cpu.toFixed(1)}%` },
    { k: "Memory", v: formatMemory(process.memoryBytes) },
    { k: "Started", v: process.startedAt },
  ].filter((fact): fact is { k: string; v: string } => Boolean(fact.v));

  return (
    <aside aria-label={process.name} className={cn(CARD, "flex w-full shrink-0 flex-col gap-3.5 p-5 @4xl/monitor:w-[330px]")}>
      <div className="flex items-center gap-3">
        <HomeioIcon name="advanced" size={48} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-[19px] font-extrabold">{process.name}</span>
          <span className="truncate text-[13px] font-bold text-fg-2">Process {process.pid}</span>
        </span>
      </div>
      {process.command ? (
        <code className="max-h-28 overflow-auto rounded-2xl bg-surface-2 px-3.5 py-3 font-mono text-[12.5px] break-all text-fg-2">
          {process.command}
        </code>
      ) : null}
      {facts.map((fact) => (
        <div key={fact.k} className="flex justify-between gap-3 border-t border-line pt-2.5 text-sm">
          <span className="font-semibold text-fg-2">{fact.k}</span>
          <span className="min-w-0 truncate text-right font-bold">{fact.v}</span>
        </div>
      ))}
    </aside>
  );
}

export function MonitorProcesses({ query, data, error }: { query: string; data?: HostProcessList; error: boolean }) {
  const [selectedPid, setSelectedPid] = useState<number | null>(null);
  const needle = query.trim().toLowerCase();
  const list = data?.processes ?? [];
  const filtered = needle
    ? list.filter((process) => process.name.toLowerCase().includes(needle) || process.command.toLowerCase().includes(needle) || String(process.pid) === needle)
    : list;
  const selected = filtered.find((process) => process.pid === selectedPid) ?? filtered[0] ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3.5 @4xl/monitor:flex-row">
      <article aria-label="System" className={cn(CARD, "flex min-w-0 flex-1 flex-col px-[18px] py-1")}>
        <div className={cn("grid h-[42px] shrink-0 items-center border-b border-line text-[13px] font-bold text-fg-2", COLUMNS)}>
          <span>Process</span>
          <span>State</span>
          <span>CPU</span>
          <span>Memory</span>
          <span>User</span>
          <span>PID</span>
        </div>
        {data?.containerOnly ? (
          <p className="mt-2 rounded-2xl bg-surface-2 px-3.5 py-2.5 text-[13px] font-semibold text-fg-2">
            Homeio runs in Docker here, so only its own processes are visible.
          </p>
        ) : null}
        {filtered.length === 0 ? (
          <p className="py-8 text-center text-sm font-semibold text-fg-2">
            {error ? "Couldn’t read the processes." : !data ? "Reading processes…" : "Nothing matches that filter."}
          </p>
        ) : (
          <div className="-mx-2.5 flex min-h-0 flex-col overflow-y-auto py-1">
            {filtered.map((process) => (
              <button
                key={process.pid}
                type="button"
                aria-pressed={selected?.pid === process.pid}
                onClick={() => setSelectedPid(process.pid)}
                className={cn(
                  "grid h-[46px] shrink-0 items-center rounded-[14px] px-2.5 text-left text-[15px] transition-colors",
                  COLUMNS,
                  selected?.pid === process.pid ? "bg-accent-soft" : "hover:bg-hover",
                )}
              >
                <span className="truncate font-bold">{process.name}</span>
                <span className="truncate font-semibold text-fg-2">{stateLabel(process.state)}</span>
                <span className="font-semibold tabular-nums">{process.cpu.toFixed(1)}%</span>
                <span className="font-semibold tabular-nums">{formatMemory(process.memoryBytes)}</span>
                <span className="truncate font-semibold text-fg-2">{process.user ?? "—"}</span>
                <span className="font-semibold text-fg-2 tabular-nums">{process.pid}</span>
              </button>
            ))}
          </div>
        )}
      </article>
      {selected ? <Details key={selected.pid} process={selected} /> : null}
    </div>
  );
}
