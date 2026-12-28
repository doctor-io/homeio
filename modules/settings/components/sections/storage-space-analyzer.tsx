"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { ChevronRight } from "@/components/icons/platform-icons";
import { Card, Notice, Row, RowButton } from "@/modules/settings/components/settings-parts";
import { formatSize } from "@/modules/settings/components/settings-model";
import { useStorageAnalysis } from "@/modules/settings/hooks/useStorageAnalysis";
import type { StorageAnalysisResult } from "@/lib/shared/contracts/storage-analysis";
import { cn } from "@/lib/utils";

const COLORS = ["#1A66E0", "#8B5CF6", "#F59E0B", "#16A34A", "#0891B2", "#EC4899"];
// Folders that Files shows under another name.
const NAMES: Record<string, string> = { ".Trash": "Trash", Download: "Downloads" };
const LINE = "grid min-h-12 w-full grid-cols-[10px_34px_minmax(0,1fr)_auto_16px] items-center gap-3 sm:grid-cols-[10px_34px_minmax(0,1fr)_auto_44px_16px] border-t border-line text-left text-[14.5px]";

function Folders({ result, onOpen, disabled }: { result: StorageAnalysisResult; onOpen: (name: string) => void; disabled: boolean }) {
  const rows = [
    ...result.folders.map((folder, index) => ({ ...folder, color: COLORS[index % COLORS.length], open: true })),
    ...(result.filesCount ? [{ name: `Files · ${result.filesCount.toLocaleString()}`, bytes: result.filesBytes, color: "#94A3B8", open: false }] : []),
    ...(result.otherFolderCount ? [{ name: `Other folders · ${result.otherFolderCount}`, bytes: result.otherFolderBytes, color: "#6B7180", open: false }] : []),
  ];
  const percent = (bytes: number) => (result.totalBytes ? (bytes / result.totalBytes) * 100 : 0);
  if (rows.length === 0) return <p className="py-3 text-sm font-semibold text-fg-2">This folder is empty.</p>;
  return (
    <>
      <div className="flex h-3.5 shrink-0 gap-0.5 overflow-hidden rounded-full bg-line" aria-hidden>
        {rows.map((row) => <span key={row.name} style={{ width: `${percent(row.bytes)}%`, background: row.color }} />)}
      </div>
      <div className="flex flex-col">
        {rows.map((row) => {
          const content = (
            <>
              <span aria-hidden className="size-2.5 rounded-full" style={{ background: row.color }} />
              <HomeioIcon name={row.open ? "folder-data" : "files"} size={34} />
              <span className="truncate font-bold" title={row.name}>{(result.path.length === 0 && NAMES[row.name]) || row.name}</span>
              <span className="font-bold tabular-nums">{formatSize(row.bytes)}</span>
              <span className="hidden text-right font-semibold text-fg-2 tabular-nums sm:block">{Math.round(percent(row.bytes))}%</span>
            </>
          );
          return row.open ? (
            <button key={row.name} type="button" aria-label={`Open ${row.name}`} disabled={disabled} onClick={() => onOpen(row.name)} className={cn(LINE, "hover:bg-hover disabled:opacity-50")}>
              {content}
              <ChevronRight className="size-3.5" strokeWidth={2.6} />
            </button>
          ) : (
            <div key={row.name} className={LINE}>{content}</div>
          );
        })}
      </div>
    </>
  );
}

/** "Space by folder" on Settings › Storage: what takes the room in DATA, one folder at a time. */
export function StorageSpaceAnalyzer({ demoMode = false }: { demoMode?: boolean }) {
  const analysis = useStorageAnalysis(!demoMode);
  const { job } = analysis;
  const path = job?.path ?? [];
  const running = job?.status === "running" || job?.status === "cancelling";
  const busy = running || analysis.pending || analysis.isPending;
  const error = analysis.actionError ?? analysis.error;
  const result = job?.result;
  if (demoMode) return null;

  const cta = running
    ? { label: "Cancel", onClick: () => analysis.cancel(job.id), disabled: job.status === "cancelling" || analysis.pending }
    : job
      ? { label: "Measure again", onClick: () => analysis.start(path), disabled: busy }
      : undefined;

  return (
    <Card title="Space by folder" wide cta={cta}>
      {!job ? (
        <Row icon="folder-data" label="See which folders take the most room" hint="Reads sizes only. Nothing is opened, moved or deleted">
          <RowButton tone="primary" disabled={busy} onClick={() => analysis.start([])}>Measure</RowButton>
        </Row>
      ) : (
        <div className="flex flex-col gap-3 pt-0.5 pb-1.5">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <nav aria-label="Folder measured" className="flex min-w-0 flex-wrap items-center gap-1 text-sm font-bold text-fg-2">
              {["DATA", ...path].map((name, index) => (
                <span key={index} className="flex min-w-0 items-center gap-1">
                  {index ? <span aria-hidden>›</span> : null}
                  {index < path.length ? (
                    <button type="button" disabled={busy} onClick={() => analysis.start(path.slice(0, index))} className="truncate font-extrabold text-link hover:underline disabled:opacity-50">{name}</button>
                  ) : (
                    <span className="truncate">{name}</span>
                  )}
                </span>
              ))}
              {result ? <span>· {formatSize(result.totalBytes)}</span> : null}
            </nav>
            <span role="status" className="text-[12.5px] font-semibold text-fg-2 tabular-nums">
              {running
                ? job.status === "cancelling" ? "Cancelling…" : `Measuring… ${job.entriesScanned.toLocaleString()} files and folders`
                : result ? `Measured ${new Date(result.completedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`
                : job.status === "cancelled" ? "Cancelled" : null}
            </span>
          </div>
          {running ? <div className="h-3.5 animate-pulse rounded-full bg-accent-soft" /> : null}
          {job.status === "failed" ? <Notice tone="bad">{job.error ?? "Homeio couldn’t measure this folder."}</Notice> : null}
          {result?.limit ? <Notice>This folder is very large, so Homeio stopped early. The real sizes are bigger.</Notice>
            : result && (result.skipped.unreadable || result.skipped.depthLimited) ? <Notice>Some folders couldn’t be read, so the real sizes may be bigger.</Notice> : null}
          {result ? <Folders result={result} disabled={busy} onOpen={(name) => analysis.start([...path, name])} /> : null}
        </div>
      )}
      {error ? <Notice tone="bad">{error.message}</Notice> : null}
    </Card>
  );
}
