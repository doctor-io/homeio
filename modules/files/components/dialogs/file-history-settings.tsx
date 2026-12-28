"use client";

import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { HISTORY_COUNTS, HISTORY_DAYS, HISTORY_FOLDERS, HISTORY_QUOTAS_MB, type FileHistoryPreferences, type FileHistorySettings, type HistoryFolder } from "@/lib/shared/contracts/file-history";
import { useFileHistoryPreferences, useSaveFileHistoryPreferences } from "@/modules/files/hooks/useFileHistory";
import { formatFileSize } from "@/modules/files/components/file-manager-presenters";

export const HISTORY_BUTTON = "rounded-full bg-surface-2 px-4 py-2 text-sm font-extrabold hover:bg-hover disabled:opacity-50";
export const HISTORY_PRIMARY = "rounded-full bg-accent-fill px-4 py-2 text-sm font-extrabold text-white hover:brightness-110 disabled:opacity-50";

function SettingsFields({ data, onClose }: { data: FileHistoryPreferences; onClose: () => void }) {
  const [draft, setDraft] = useState(data.settings);
  const [confirmed, setConfirmed] = useState(false);
  const save = useSaveFileHistoryPreferences();
  const reduced = data.settings.enabled && (!draft.enabled || data.settings.folders.some((f) => !draft.folders.includes(f)) || draft.maxVersions < data.settings.maxVersions || draft.retentionDays < data.settings.retentionDays || draft.quotaMb < data.settings.quotaMb);
  const update = (next: FileHistorySettings) => { setDraft(next); setConfirmed(false); };
  function toggle(folder: HistoryFolder) {
    update({ ...draft, folders: draft.folders.includes(folder) ? draft.folders.filter((f) => f !== folder) : [...draft.folders, folder] });
  }
  return <>
    <div className="flex items-center justify-between gap-3 rounded-2xl bg-surface-2 p-4">
      <div><h3 className="font-extrabold">Version history</h3><p className="text-sm text-fg-2">Off by default. Track supported text edits only.</p></div>
      <Switch aria-label="Enable version history" checked={draft.enabled} onCheckedChange={(enabled) => update({ ...draft, enabled })} />
    </div>
    <fieldset disabled={!draft.enabled || save.isPending} className="space-y-3 disabled:opacity-50">
      <legend className="sr-only">Version history retention</legend>
      <div className="divide-y divide-line rounded-2xl bg-bg px-4">
        {HISTORY_FOLDERS.map((folder) => <label key={folder} className="flex items-center justify-between gap-3 py-3 text-sm font-bold">
          <span>{folder === "Download" ? "Downloads" : folder}</span><Switch aria-label={folder === "Download" ? "Downloads" : folder} checked={draft.folders.includes(folder)} onCheckedChange={() => toggle(folder)} />
        </label>)}
      </div>
      <div className="space-y-2 rounded-2xl bg-bg p-4">
        <label className="flex items-center justify-between gap-3 text-sm font-bold">Keep versions for<select aria-label="Keep versions for" className="rounded-lg bg-surface p-2" value={draft.retentionDays} onChange={(e) => update({ ...draft, retentionDays: Number(e.target.value) as FileHistorySettings["retentionDays"] })}>{HISTORY_DAYS.map(n => <option value={n} key={n}>{n} {n === 1 ? "day" : "days"}</option>)}</select></label>
        <label className="flex items-center justify-between gap-3 text-sm font-bold">Maximum versions per file<select aria-label="Maximum versions per file" className="rounded-lg bg-surface p-2" value={draft.maxVersions} onChange={(e) => update({ ...draft, maxVersions: Number(e.target.value) as FileHistorySettings["maxVersions"] })}>{HISTORY_COUNTS.map(n => <option value={n} key={n}>{n}</option>)}</select></label>
        <label className="flex items-center justify-between gap-3 text-sm font-bold">Storage limit<select aria-label="History storage limit" className="rounded-lg bg-surface p-2" value={draft.quotaMb} onChange={(e) => update({ ...draft, quotaMb: Number(e.target.value) as FileHistorySettings["quotaMb"] })}>{HISTORY_QUOTAS_MB.map(n => <option value={n} key={n}>{n} MiB</option>)}</select></label>
      </div>
    </fieldset>
    <div className="space-y-2 rounded-2xl bg-surface-2 p-4 text-sm">
      <div className="flex flex-wrap justify-between gap-2 font-bold"><span>History storage used</span><span>{formatFileSize(data.usedBytes)} of {draft.quotaMb} MiB</span></div>
      <progress aria-label="History storage used" max={draft.quotaMb * 1024 * 1024} value={Math.min(data.usedBytes, draft.quotaMb * 1024 * 1024)} className="h-2 w-full accent-accent-fill"/>
      <p className="text-fg-2">Compressed versions of supported UTF-8 files up to 128 KiB. No external edits, uploads, or backups are copied. Turning history off deletes retained versions.</p>
    </div>
    {reduced ? <label className="flex items-start gap-2 text-sm font-semibold text-warn-ink"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />I understand older versions outside these settings will be removed.</label> : null}
    {save.error ? <p role="alert" className="text-sm text-danger-ink">{save.error.message}</p> : null}
    <div className="flex justify-end gap-2">
      <button type="button" className={HISTORY_BUTTON} onClick={onClose}>Cancel</button>
      <button type="button" className={HISTORY_PRIMARY} disabled={save.isPending || (reduced && !confirmed) || (draft.enabled && !draft.folders.length)} onClick={() => save.mutate({ settings: draft, confirmed }, { onSuccess: onClose })}>{save.isPending ? "Saving…" : "Save settings"}</button>
    </div>
  </>;
}
export function FileHistorySettingsDialog({ onClose }: { onClose: () => void }) {
  const prefs = useFileHistoryPreferences();
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-[520px]">
      <DialogHeader><DialogTitle>Version history settings</DialogTitle><DialogDescription>Choose how much file history Homeio keeps.</DialogDescription></DialogHeader>
      {prefs.isPending ? <p role="status">Loading settings…</p> : prefs.isError || !prefs.data ? <p role="alert">Could not read version history settings.</p> : <SettingsFields data={prefs.data} onClose={onClose}/>}
    </DialogContent>
  </Dialog>;
}
