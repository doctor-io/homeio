"use client";

import { Fragment } from "react";
import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Card, Chip, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/modules/settings/components/settings-parts";
import { formatSize } from "@/modules/settings/components/settings-model";
import { useStorageAnalysis } from "@/modules/settings/hooks/useStorageAnalysis";
import type { StorageAnalysisResult } from "@/lib/shared/contracts/storage-analysis";

const COLORS = ["#1A66E0", "#8B5CF6", "#F59E0B", "#16A34A", "#0891B2", "#EC4899"];

function Breakdown({ result, onOpen, disabled }: {
  result: StorageAnalysisResult;
  onOpen: (name: string) => void;
  disabled: boolean;
}) {
  const rows = [
    ...result.folders.map((folder, index) => ({
      ...folder, color: COLORS[index % COLORS.length], folder: true, key: `folder:${folder.name}`,
    })),
    ...(result.filesCount ? [{
      name: "Files in this folder", bytes: result.filesBytes, color: "#94a3b8", folder: false, key: "files",
    }] : []),
    ...(result.otherFolderCount ? [{
      name: `Other folders (${result.otherFolderCount})`, bytes: result.otherFolderBytes, color: "#64748b", folder: false, key: "other",
    }] : []),
  ];
  const partial = result.limit || result.skipped.unreadable > 0 || result.skipped.depthLimited > 0;
  const percent = (bytes: number) => result.totalBytes ? bytes / result.totalBytes * 100 : 0;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-xs font-bold text-fg-2">Space scanned</p>
          <p className="text-[30px] leading-tight font-extrabold tracking-tight">{formatSize(result.totalBytes)}</p>
        </div>
        <Chip tone={partial ? "warn" : "ok"}>{partial ? "Partial scan" : "Scan complete"}</Chip>
      </div>
      <div className="flex h-4 overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
        {rows.map((row) => <span key={row.key} style={{ width: `${percent(row.bytes)}%`, backgroundColor: row.color }} />)}
      </div>
      {partial ? <Notice>Some entries could not be scanned. {result.limit === "time" ? "Time limit reached." : result.limit === "entries" ? "Entry limit reached." : ""} Sizes may be incomplete.</Notice> : null}
      {rows.length ? (
        <div className="max-h-[320px] overflow-y-auto">
          <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 px-2 pb-1 text-xs font-bold text-fg-2">
            <span>Folder</span><span>Size</span><span className="w-14 text-right">Share</span>
          </div>
          {rows.map((row) => {
            const content = <>
              <span className="flex min-w-0 items-center gap-2">
                <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: row.color }} />
                {row.folder ? <HomeioIcon name="folder-data" size={25} /> : null}
                <span className="min-w-0 truncate font-semibold" title={row.name}>{row.name}</span>
              </span>
              <span className="font-bold tabular-nums">{formatSize(row.bytes)}</span>
              <span className="w-14 text-right text-fg-2 tabular-nums">{percent(row.bytes).toFixed(1)}%{row.folder ? " ›" : ""}</span>
            </>;
            const classes = "grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 border-t border-line px-2 py-2.5 text-left text-sm";
            return row.folder ? (
              <button type="button" key={row.key} className={`${classes} rounded-md hover:bg-surface-2 disabled:opacity-50`} disabled={disabled} onClick={() => onOpen(row.name)} aria-label={`Analyze ${row.name}`}>
                {content}
              </button>
            ) : <div key={row.key} className={classes}>{content}</div>;
          })}
        </div>
      ) : <p className="py-3 text-sm text-fg-2">No scannable files or folders found.</p>}
      <p className="text-xs leading-relaxed text-fg-2">
        {result.entriesScanned.toLocaleString()} entries checked · {result.skipped.links} links, {result.skipped.mounts} mounts or shared views, {result.skipped.unreadable} unreadable, {result.skipped.special} special, {result.skipped.depthLimited} depth-limited and {result.skipped.hardLinks} duplicate hard links skipped.
      </p>
    </div>
  );
}

export function StorageSpaceAnalyzer({ demoMode = false }: { demoMode?: boolean }) {
  const analysis = useStorageAnalysis(!demoMode);
  const job = analysis.job;
  const path = job?.path ?? [];
  const running = job?.status === "running" || job?.status === "cancelling";
  const busy = running || analysis.pending || analysis.isPending;
  const error = analysis.actionError ?? analysis.error;

  return (
    <Card title="Analyze space" wide className="pb-4">
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-1 text-sm text-fg-2">Find what is taking up space in your local managed storage.</p>
          {demoMode ? <Chip tone="off">Unavailable in demo</Chip> : running ? (
            <button type="button" className={SECONDARY_BUTTON} disabled={job.status === "cancelling" || analysis.pending} onClick={() => analysis.cancel(job.id)}>
              {job.status === "cancelling" ? "Cancelling…" : "Cancel scan"}
            </button>
          ) : (
            <button type="button" className={PRIMARY_BUTTON} disabled={busy} onClick={() => analysis.start(path)}>
              {analysis.pending ? "Starting…" : job ? "Scan again" : "Scan now"}
            </button>
          )}
        </div>
        {!demoMode && <>
          <nav aria-label="Analysis folder" className="flex flex-wrap items-center gap-1 text-sm font-bold">
            <button type="button" disabled={busy || !path.length} className="rounded-md px-1 text-link hover:underline disabled:text-fg-2 disabled:no-underline" onClick={() => analysis.start([])}>Data root</button>
            {path.map((name, index) => (
              <Fragment key={index}>
                <span className="text-fg-3" aria-hidden="true">/</span>
                <button type="button" disabled={busy || index === path.length - 1} className="min-w-0 max-w-full truncate rounded-md px-1 text-link hover:underline disabled:text-fg-2 disabled:no-underline" onClick={() => analysis.start(path.slice(0, index + 1))} title={name}>{name}</button>
              </Fragment>
            ))}
          </nav>
          {error ? <Notice tone="bad">{error.message} <button type="button" className="font-bold underline" onClick={() => void analysis.refetch()}>Refresh status</button></Notice> : null}
          <div aria-live="polite" role="status">
            {running ? (
              <div className="rounded-xl bg-surface-2 p-4">
                <div className="flex items-center justify-between gap-2 text-sm font-bold"><span>{job.status === "cancelling" ? "Cancelling scan…" : "Scanning folders…"}</span><span className="tabular-nums">{job.entriesScanned.toLocaleString()} entries</span></div>
                <div className="mt-3 h-2 overflow-hidden rounded-full bg-surface-3"><div className="h-full w-1/3 animate-pulse rounded-full bg-accent-fill" /></div>
              </div>
            ) : job?.status === "failed" ? <Notice tone="bad">{job.error ?? "Scan failed."}</Notice>
              : job?.status === "cancelled" ? <Notice tone="info">Scan cancelled. Start a new scan when ready.</Notice>
              : null}
          </div>
          {job?.result ? <Breakdown result={job.result} disabled={busy} onOpen={(name) => analysis.start([...path, name])} /> : !running && !job && !analysis.isPending ? (
            <div className="flex items-center gap-3 rounded-xl bg-surface-2 p-4">
              <HomeioIcon name="folder-data" size={42} />
              <p className="text-sm text-fg-2">Start a read-only scan to see folder sizes. Nothing will be deleted or moved.</p>
            </div>
          ) : null}
        </>}
        <p className="text-xs leading-relaxed text-fg-2">Allocated space in the scanned folder, not the whole disk. Links, shared views and other mounts are excluded. A scan may not capture changes made while it runs.</p>
      </div>
    </Card>
  );
}
