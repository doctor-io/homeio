"use client";

import { useState } from "react";
import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { HISTORY_COUNTS, HISTORY_DAYS, HISTORY_FOLDERS, HISTORY_QUOTAS_MB, type FileHistoryPreferences, type FileHistorySettings, type HistoryFolder } from "@/lib/shared/contracts/file-history";
import { useFileHistoryPreferences, useSaveFileHistoryPreferences } from "@/modules/files/hooks/useFileHistory";
import { formatFileSize } from "@/modules/files/components/file-manager-presenters";

const FOLDERS = {
  Documents: { label: "Documents", icon: "folder-documents" },
  Download: { label: "Downloads", icon: "folder-downloads" },
  Media: { label: "Media", icon: "folder-media" },
  Pictures: { label: "Pictures", icon: "folder-pictures" },
} as const satisfies Record<HistoryFolder, { label: string; icon: string }>;

const ROW = "flex min-h-12 items-center gap-3 border-t border-line text-[15px] font-bold";
const BUTTON = "h-11 rounded-full px-5 text-[15px] font-extrabold disabled:opacity-50";

function Limit<T extends number>({ label, value, options, format, onChange }: { label: string; value: T; options: readonly T[]; format: (value: T) => string; onChange: (value: T) => void }) {
  return (
    <label className={ROW}>
      <span className="flex-1">{label}</span>
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(Number(event.target.value) as T)}
        className="appearance-none rounded-xl bg-surface-2 px-3 py-2 text-center text-sm font-extrabold hover:bg-surface-3"
      >
        {options.map((option) => <option key={option} value={option}>{format(option)}</option>)}
      </select>
    </label>
  );
}

function SettingsFields({ data, onClose }: { data: FileHistoryPreferences; onClose: () => void }) {
  const [draft, setDraft] = useState(data.settings);
  const [confirmed, setConfirmed] = useState(false);
  const save = useSaveFileHistoryPreferences();
  const reduced = data.settings.enabled && (!draft.enabled || data.settings.folders.some((f) => !draft.folders.includes(f)) || draft.maxVersions < data.settings.maxVersions || draft.retentionDays < data.settings.retentionDays || draft.quotaMb < data.settings.quotaMb);
  const update = (change: Partial<FileHistorySettings>) => { setDraft({ ...draft, ...change }); setConfirmed(false); };
  const toggle = (folder: HistoryFolder) =>
    update({ folders: draft.folders.includes(folder) ? draft.folders.filter((f) => f !== folder) : [...draft.folders, folder] });
  return (
    <>
      <div className="flex items-center gap-3.5">
        <div className="flex flex-1 flex-col gap-1">
          <DialogTitle>Version history</DialogTitle>
          <DialogDescription>Keep the previous text when you edit a file in Homeio</DialogDescription>
        </div>
        <Switch aria-label="Version history" checked={draft.enabled} onCheckedChange={(enabled) => update({ enabled })} />
      </div>
      <fieldset disabled={!draft.enabled || save.isPending} className="flex min-w-0 flex-col disabled:opacity-50">
        <legend className="sr-only">What to keep</legend>
        {HISTORY_FOLDERS.map((folder) => (
          <label key={folder} className={ROW}>
            <HomeioIcon name={FOLDERS[folder].icon} size={30} />
            <span className="flex-1">{FOLDERS[folder].label}</span>
            <Switch aria-label={FOLDERS[folder].label} checked={draft.folders.includes(folder)} onCheckedChange={() => toggle(folder)} />
          </label>
        ))}
        <Limit label="Keep versions for" value={draft.retentionDays} options={HISTORY_DAYS} format={(n) => `${n} ${n === 1 ? "day" : "days"}`} onChange={(retentionDays) => update({ retentionDays })} />
        <Limit label="Versions per file" value={draft.maxVersions} options={HISTORY_COUNTS} format={String} onChange={(maxVersions) => update({ maxVersions })} />
        <Limit label="Space limit" value={draft.quotaMb} options={HISTORY_QUOTAS_MB} format={(n) => `${n} MB`} onChange={(quotaMb) => update({ quotaMb })} />
      </fieldset>
      <p className="text-[13px] font-medium text-fg-2">
        {data.usedBytes ? `${formatFileSize(data.usedBytes)} used. ` : ""}Works for text files up to 128 KB (txt, md, csv, json, yaml). Turning it off deletes the versions kept.
      </p>
      {reduced ? (
        <label className="flex items-start gap-2.5 rounded-2xl bg-warn-soft px-4 py-3 text-sm font-semibold text-warn-ink">
          <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} className="mt-0.5 size-4 shrink-0" />
          Delete the versions that don’t fit these settings
        </label>
      ) : null}
      {save.error ? <p role="alert" className="rounded-2xl bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink">{save.error.message}</p> : null}
      <div className="flex justify-end gap-2.5">
        <button type="button" onClick={onClose} className={`${BUTTON} bg-surface-2 hover:bg-surface-3`}>Cancel</button>
        <button
          type="button"
          disabled={save.isPending || (reduced && !confirmed) || (draft.enabled && !draft.folders.length)}
          onClick={() => save.mutate({ settings: draft, confirmed }, { onSuccess: onClose })}
          className={`${BUTTON} bg-accent-fill text-white hover:brightness-110`}
        >
          {save.isPending ? "Saving…" : "Save"}
        </button>
      </div>
    </>
  );
}

export function FileHistorySettingsDialog({ onClose }: { onClose: () => void }) {
  const prefs = useFileHistoryPreferences();
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent showCloseButton={false} className="max-h-[90dvh] overflow-y-auto font-sans sm:max-w-[520px]">
        {prefs.data ? <SettingsFields data={prefs.data} onClose={onClose} /> : (
          <>
            <DialogTitle>Version history</DialogTitle>
            <DialogDescription role={prefs.isError ? "alert" : "status"}>{prefs.isError ? "Homeio couldn’t read these settings." : "Reading the settings…"}</DialogDescription>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
