"use client";

import { X } from "@/components/icons/platform-icons";
import { useState } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useFileHistory, useFileVersion, useRestoreFileVersion } from "@/modules/files/hooks/useFileHistory";
import { formatFileSize, type FileEntry } from "@/modules/files/components/file-manager-presenters";
import { cn } from "@/lib/utils";

const date = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const LINE = "flex min-h-11 w-full items-center justify-between gap-2.5 rounded-[14px] px-3 text-left text-sm font-bold";

export function FileHistoryPanel({ entry, onClose, onSettings }: { entry: FileEntry; onClose: () => void; onSettings: () => void }) {
  const history = useFileHistory(entry.path);
  const [selected, setSelected] = useState("");
  const [confirmation, setConfirmation] = useState<{ id: string; expectedMtimeMs: number } | null>(null);
  const [message, setMessage] = useState("");
  const versions = history.data?.versions ?? [];
  // Nothing picked yet: the newest one.
  const versionId = (versions.find((row) => row.id === selected) ?? versions[0])?.id ?? "";
  const preview = useFileVersion(entry.path, versionId);
  const restore = useRestoreFileVersion(entry.path);

  function download() {
    if (!preview.data || preview.data.id !== versionId) return;
    const objectUrl = URL.createObjectURL(new Blob([preview.data.content], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = `version-${entry.name}`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }

  function confirm() {
    if (!confirmation) return;
    const input = confirmation;
    setConfirmation(null);
    setMessage("");
    restore.mutate(input, { onSuccess: () => { setSelected(""); setMessage("Restored. The text it replaced is in the list."); } });
  }

  const empty = !history.data ? null
    : !history.data.eligible ? "Versions are only kept for text files up to 128 KB."
    : !history.data.tracking ? "Version history is off for this folder."
    : versions.length === 0 ? "No previous version yet. The next time you edit this file in Homeio, its current text is kept here." : null;

  return (
    <aside
      aria-label="Version history"
      className="absolute inset-3 z-[100] flex min-w-0 flex-col gap-3 overflow-y-auto rounded-[22px] bg-surface p-5 shadow-[var(--shadow-panel)] @5xl/files:static @5xl/files:w-[340px] @5xl/files:shrink-0 @5xl/files:shadow-[var(--shadow-hairline)]"
    >
      <header className="flex items-start gap-2.5">
        <div className="min-w-0 flex-1">
          <h2 className="text-[19px] leading-tight font-extrabold">Version history</h2>
          <p className="text-[13px] font-semibold break-words text-fg-2">{entry.name}</p>
        </div>
        <button type="button" aria-label="Close version history" onClick={onClose} className="flex size-[34px] shrink-0 items-center justify-center rounded-full bg-window-control hover:bg-hover">
          <X className="size-3.5" strokeWidth={2.6} />
        </button>
      </header>
      {history.isPending ? <p role="status" className="text-sm font-semibold text-fg-2">Reading the versions…</p> : null}
      {history.isError ? <p role="alert" className="text-sm font-semibold text-danger-ink">{history.error.message}</p> : null}
      {empty ? <p className="text-sm font-semibold text-fg-2">{empty}</p> : null}
      {history.data && versions.length ? (
        <>
          <div className="-mx-2 flex max-h-[240px] shrink-0 flex-col gap-0.5 overflow-y-auto">
            <div className={LINE}><span>Now</span><span className="text-[13px] font-semibold text-fg-2">{formatFileSize(history.data.current.sizeBytes)}</span></div>
            {versions.map((version) => (
              <button
                key={version.id}
                type="button"
                aria-pressed={versionId === version.id}
                onClick={() => { setSelected(version.id); setMessage(""); }}
                className={cn(LINE, versionId === version.id ? "bg-accent-soft text-accent-ink" : "hover:bg-hover")}
              >
                <span>{date(version.capturedAt)}</span>
                <span className={cn("text-[13px] font-semibold", versionId !== version.id && "text-fg-2")}>{formatFileSize(version.sizeBytes)}</span>
              </button>
            ))}
          </div>
          <pre role={preview.isError ? "alert" : undefined} aria-label="Text of this version" tabIndex={0} className="min-h-32 flex-1 overflow-auto rounded-[14px] bg-bg px-3.5 py-3 font-mono text-xs leading-[1.7] break-words whitespace-pre-wrap">
            {preview.isError ? preview.error.message : preview.data ? preview.data.content : "Reading this version…"}
          </pre>
          <div className="grid shrink-0 grid-cols-2 gap-2">
            <button
              type="button"
              disabled={!preview.data || restore.isPending || history.isFetching || history.isError}
              onClick={() => setConfirmation({ id: versionId, expectedMtimeMs: history.data!.current.mtimeMs })}
              className="h-11 rounded-full bg-accent-fill text-sm font-extrabold text-white hover:brightness-110 disabled:opacity-50"
            >
              Restore
            </button>
            <button type="button" disabled={!preview.data} onClick={download} className="h-11 rounded-full bg-surface-2 text-sm font-bold hover:bg-surface-3 disabled:opacity-50">
              Download
            </button>
          </div>
        </>
      ) : null}
      {restore.error ? <p role="alert" className="text-sm font-semibold text-danger-ink">{restore.error.message}</p> : null}
      {message ? <p role="status" className="text-sm font-semibold text-ok-ink">{message}</p> : null}
      <button type="button" onClick={onSettings} className="self-start text-[13px] font-extrabold text-link hover:underline">Version history settings</button>
      <AlertDialog open={Boolean(confirmation)} onOpenChange={(open) => { if (!open) setConfirmation(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore this version?</AlertDialogTitle>
            <AlertDialogDescription>The current text is kept as a version first, so you can go back.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirm}>Restore</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </aside>
  );
}
