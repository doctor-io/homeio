"use client";

import { Clock, Download, History, X } from "lucide-react";
import { useState } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useFileHistory, useFileVersion, useRestoreFileVersion } from "@/modules/files/hooks/useFileHistory";
import { HISTORY_BUTTON, HISTORY_PRIMARY } from "@/modules/files/components/dialogs/file-history-settings";
import { formatFileSize, type FileEntry } from "@/modules/files/components/file-manager-presenters";
import { cn } from "@/lib/utils";

const date = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
export function FileHistoryPanel({ entry, onClose, onSettings }: { entry: FileEntry; onClose: () => void; onSettings: () => void }) {
  const history = useFileHistory(entry.path);
  const [selected, setSelected] = useState("");
  const [confirmation, setConfirmation] = useState<{ id: string; expectedMtimeMs: number } | null>(null);
  const [message, setMessage] = useState("");
  const versionId = history.data?.versions.some(row => row.id === selected) ? selected : "";
  const preview = useFileVersion(entry.path, versionId);
  const restore = useRestoreFileVersion(entry.path);
  function download() {
    if (!preview.data || preview.data.id !== versionId) return;
    const objectUrl = URL.createObjectURL(new Blob([preview.data.content], { type: "text/plain;charset=utf-8" }));
    const anchor = document.createElement("a"); anchor.href = objectUrl; anchor.download = `version-${entry.name}`; anchor.click(); setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
  function confirm() {
    if (!confirmation) return;
    const input = confirmation; setConfirmation(null); setMessage("");
    restore.mutate(input, { onSuccess: () => { setSelected(""); setMessage("Version restored. The previous current version was preserved."); } });
  }
  return <aside aria-label="Version history" className="absolute inset-3 z-[100] flex min-w-0 flex-col gap-4 overflow-y-auto rounded-[24px] bg-bg p-5 shadow-[var(--shadow-panel)] @5xl/files:static @5xl/files:w-[360px] @5xl/files:shrink-0 @5xl/files:shadow-none">
    <header className="flex justify-between gap-2">
      <div className="min-w-0"><h2 className="text-2xl font-extrabold">Version history</h2><p className="break-words text-sm font-semibold text-fg-2">{entry.name}</p></div>
      <button type="button" aria-label="Close version history" onClick={onClose} className="h-9 w-9 shrink-0 rounded-full bg-surface-2 p-2"><X size={18}/></button>
    </header>
    {history.isPending ? <p role="status">Loading history…</p> : history.isError ? <p role="alert" className="text-sm text-danger-ink">{history.error.message}</p> : history.data && <>
      <div className="flex items-start gap-2 rounded-xl bg-surface-2 p-3"><Clock size={17} className="mt-0.5 shrink-0 text-fg-2"/><div><div className="text-sm font-extrabold">Current version</div><div className="text-xs text-fg-2">{date(history.data.current.modifiedAt)} · {formatFileSize(history.data.current.sizeBytes)}</div></div></div>
      {!history.data.eligible ? <p className="text-sm text-fg-2">History supports selected small local text files up to 128 KiB.</p> : !history.data.tracking ? <p className="text-sm text-fg-2">Version history is turned off for this folder. Enable it in retention settings to keep future edits.</p> : history.data.versions.length === 0 ? <p className="text-sm text-fg-2">No previous versions yet. Your next supported edit can create one.</p> : <div className="space-y-2">
        {history.data.versions.map(v => <button key={v.id} type="button" aria-pressed={versionId === v.id} className={cn("flex w-full items-start gap-2 rounded-xl p-3 text-left text-sm font-bold", versionId === v.id ? "bg-accent-soft text-accent-ink" : "bg-surface hover:bg-hover")} onClick={() => { setSelected(v.id); setMessage(""); }}>
          <History size={16} className="mt-0.5 shrink-0"/><span>{date(v.capturedAt)}<span className="block text-xs font-semibold">{formatFileSize(v.sizeBytes)}</span></span>
        </button>)}
      </div>}
      {versionId ? <section className="space-y-3">
        <h3 className="font-extrabold">Version preview</h3>
        {preview.isPending ? <p role="status">Loading version…</p> : preview.isError ? <p role="alert">{preview.error.message}</p> : preview.data ? <>
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-surface p-3 font-mono text-xs">{preview.data.content}</pre>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={download} className={cn(HISTORY_BUTTON, "flex items-center gap-1.5")}><Download size={14}/>Download</button>
            <button type="button" disabled={restore.isPending || history.isFetching || history.isError} onClick={() => setConfirmation({ id: versionId, expectedMtimeMs: history.data!.current.mtimeMs })} className={HISTORY_PRIMARY}>Restore version</button>
          </div><p className="text-xs text-fg-2">Restoring first preserves the current file. Older versions may be pruned within your limits.</p>
        </> : null}
      </section> : null}
      {restore.error ? <p role="alert" className="text-sm text-danger-ink">{restore.error.message}</p> : null}
      {message ? <p role="status" className="text-sm font-bold text-ok-ink">{message}</p> : null}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3"><span className="text-sm text-fg-2">{history.data.versions.length} previous versions</span><button type="button" onClick={onSettings} className="text-sm font-extrabold text-accent-ink">Retention settings</button></div>
    </>}
    {history.isError ? <button type="button" className={HISTORY_BUTTON} onClick={() => void history.refetch()}>Retry</button> : null}
    <AlertDialog open={Boolean(confirmation)} onOpenChange={open => { if (!open) setConfirmation(null); }}>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Restore this version?</AlertDialogTitle><AlertDialogDescription>Your current file will be saved as a previous version before restoring. Retention limits still apply.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={confirm}>Restore version</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </aside>;
}
