"use client";

import { BackupArchiveCheckRow } from "@/modules/settings/components/sections/backup-archive-check";
import { OffsiteDialog, useCopyNow, useOffsite } from "@/modules/settings/components/sections/offsite-dialog";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import type { SetupRestoreRequest } from "@/lib/shared/contracts/onboarding";
import type { SystemBackupSummary } from "@/lib/shared/contracts/system";
import { backupSourcesRequest } from "@/modules/settings/hooks/backend/api";
import { useQuery } from "@tanstack/react-query";
import { nextBackupAt } from "@/modules/system/hooks/useQuickStatus";
import {
  Card,
  CardGrid,
  Field,
  FIELD,
  Gallery,
  GalleryItem,
  Hero,
  Notice,
  PRIMARY_BUTTON,
  Row,
  RowButton,
  SECONDARY_BUTTON,
  errorText,
} from "@/modules/settings/components/settings-parts";
import {
  DAY_OF_WEEK_OPTIONS,
  SCHEDULE_TIME_OPTIONS,
  capitalize,
  describeSchedule,
  formatSize,
  formatWhen,
  isBackupRetentionCountValid,
  type DayOfWeek,
  type SettingsBackend,
} from "@/modules/settings/components/settings-model";
import { useState } from "react";

const NIGHTS = 14;

/** One bar per day for the last two weeks: the day's backup, failed, or none. */
export function backupNights(backups: SystemBackupSummary[], now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Array.from({ length: NIGHTS }, (_, index) => {
    const day = new Date(today);
    day.setDate(today.getDate() - (NIGHTS - 1 - index));
    return day;
  });
  const largest = Math.max(1, ...backups.map((backup) => backup.sizeBytes));
  return days.map((day, index) => {
    const onDay = backups.filter((backup) => {
      const at = new Date(backup.createdAt);
      return at.getFullYear() === day.getFullYear() && at.getMonth() === day.getMonth() && at.getDate() === day.getDate();
    });
    const completed = onDay.find((backup) => backup.status === "completed");
    const failed = !completed && onDay.some((backup) => backup.status === "failed");
    return {
      label: `${day.toLocaleDateString(undefined, { day: "numeric", month: "short" })}: ${completed ? `OK, ${formatSize(completed.sizeBytes)}` : failed ? "Failed" : "No backup"}`,
      state: completed ? (index === NIGHTS - 1 ? "today" : "ok") : failed ? "failed" : "none",
      height: completed ? Math.max(14, Math.round((completed.sizeBytes / largest) * 54)) : failed ? 54 : 6,
    } as const;
  });
}

function ScheduleDialog({ backend, onOpenChange }: { backend: SettingsBackend; onOpenChange: (open: boolean) => void }) {
  const saved = backend.backup.settings;
  const [enabled, setEnabled] = useState(saved.enabled);
  const [frequency, setFrequency] = useState(saved.frequency);
  const [dayOfWeek, setDayOfWeek] = useState<DayOfWeek>(saved.dayOfWeek);
  const [time, setTime] = useState(saved.time);
  const [retention, setRetention] = useState(String(saved.retentionCount));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keep = Number.parseInt(retention, 10);
  const valid = isBackupRetentionCountValid(keep);

  async function save() {
    if (!valid) return;
    setSaving(true);
    setError(null);
    try {
      await backend.actions.saveBackupSettings({ enabled, frequency, dayOfWeek, time, retentionCount: keep });
      onOpenChange(false);
    } catch (reason) {
      setError(errorText(reason, "The schedule couldn’t be saved."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Backup schedule</DialogTitle>
          <DialogDescription>Homeio’s database, settings, apps and their data, in one archive. Your files (Documents, Media, Pictures, Downloads) aren’t included: copy them to another disk.</DialogDescription>
        </DialogHeader>
        <label className="flex items-center justify-between gap-3 text-[15px] font-bold">
          Back up by itself
          <Switch checked={enabled} onCheckedChange={setEnabled} aria-label="Back up by itself" />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <Field label="How often">
            <select className={FIELD} value={frequency} disabled={!enabled} onChange={(event) => setFrequency(event.target.value as "daily" | "weekly")}>
              <option value="daily">Every night</option>
              <option value="weekly">Once a week</option>
            </select>
          </Field>
          <Field label="At">
            <select className={FIELD} value={time} disabled={!enabled} onChange={(event) => setTime(event.target.value)}>
              {SCHEDULE_TIME_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </Field>
          {frequency === "weekly" ? (
            <Field label="On">
              <select className={FIELD} value={dayOfWeek} disabled={!enabled} onChange={(event) => setDayOfWeek(event.target.value as DayOfWeek)}>
                {DAY_OF_WEEK_OPTIONS.map((day) => (
                  <option key={day} value={day}>
                    {capitalize(day)}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          <Field label="Keep the last" hint={valid ? undefined : "Between 1 and 365."}>
            <input className={FIELD} type="number" min={1} max={365} value={retention} onChange={(event) => setRetention(event.target.value)} />
          </Field>
        </div>
        {error ? <Notice tone="bad">{error}</Notice> : null}
        <DialogFooter>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
            Cancel
          </button>
          <button type="button" className={PRIMARY_BUTTON} disabled={!valid || saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Save"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function BackupSection({ backend }: { backend: SettingsBackend }) {
  const backup = backend.backup;
  const [scheduling, setScheduling] = useState(false);
  const [offsiteOpen, setOffsiteOpen] = useState(false);
  const offsite = useOffsite().data ?? null;
  const copyNow = useCopyNow();
  const [picking, setPicking] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<{ request: SetupRestoreRequest; createdAt: string } | null>(null);
  const backups = [...backup.backups].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const latest = backups.find((entry) => entry.status === "completed") ?? null;
  const recent = backups.slice(0, NIGHTS);
  const okCount = recent.filter((entry) => entry.status === "completed").length;
  const next = nextBackupAt(backup.settings);
  const nights = backupNights(backups);
  const totalSize = backups.reduce((sum, entry) => sum + (entry.status === "completed" ? entry.sizeBytes : 0), 0);
  const restoreUnavailable = backup.availability?.restore.available === false ? backup.availability.restore.reason : null;
  const schedule = backup.settings.enabled ? describeSchedule(backup.settings) : "Off";

  return (
    <>
      {backup.settings.error ? <Notice>{backup.settings.error}</Notice> : null}
      {backup.runNow.error ? <Notice tone="bad">{backup.runNow.error}</Notice> : null}
      {backup.availability?.runNow.available === false ? <Notice tone="info">{backup.availability.runNow.reason}</Notice> : null}
      <Hero
        label="Backup and restore"
        icon="backup"
        title={latest ? `Backed up ${formatWhen(latest.createdAt)}` : backup.isLoading ? "Backups" : "No backup yet"}
        sub={capitalize(
          [latest ? formatSize(latest.sizeBytes) : null, next ? `next ${formatWhen(next.toISOString())}` : "no schedule"]
            .filter(Boolean)
            .join(" · "),
        )}
        chips={
          recent.length
            ? [{ text: `${okCount} of the last ${recent.length} OK`, tone: okCount === recent.length ? "ok" : "warn" }]
            : [{ text: "Nothing backed up yet", tone: "off" }]
        }
        stats={[
          { label: "Keep", value: `Last ${backup.settings.retentionCount}` },
          { label: "Size", value: latest ? formatSize(latest.sizeBytes) : "—" },
          { label: "Saved to", value: backup.backupRoot },
          { label: "Schedule", value: backup.settings.enabled ? capitalize(backup.settings.frequency) : "Off" },
        ]}
        actions={
          <button type="button" className={SECONDARY_BUTTON} onClick={() => setPicking(true)}>
            Restore…
          </button>
        }
      />
      <CardGrid>
        <Card title={`Last ${NIGHTS} nights`} wide>
          <div className="flex flex-col gap-2 pt-1 pb-2.5">
            <div className="grid h-[54px] grid-cols-14 items-end gap-1.5">
              {nights.map((night) => (
                <span
                  key={night.label}
                  title={night.label}
                  className={
                    night.state === "failed"
                      ? "rounded-md bg-danger"
                      : night.state === "today"
                        ? "rounded-md bg-accent-fill"
                        : night.state === "ok"
                          ? "rounded-md bg-ok"
                          : "rounded-md bg-line"
                  }
                  style={{ height: night.height }}
                />
              ))}
            </div>
            <div className="flex justify-between gap-2 text-xs font-bold text-fg-2">
              <span>{nights[0]?.label.split(":")[0]}</span>
              <span className="hidden @2xl/settings:inline">One bar per night · height is the size</span>
              <span>Today</span>
            </div>
          </div>
        </Card>
        <Card title="Archive integrity" wide>
          <BackupArchiveCheckRow latestId={latest?.id ?? null} />
        </Card>
        <Card title="Where backups go" wide>
          <Gallery cols={2}>
            <GalleryItem
              icon="folder-data"
              title="On this server"
              sub={`${backup.backupRoot} · ${formatSize(totalSize)}`}
              chip={schedule}
              tone={backup.settings.enabled ? "ok" : "off"}
              action={{ label: "Settings", onClick: () => setScheduling(true) }}
            />
            <GalleryItem
              icon="nas"
              title="Somewhere else"
              sub={
                offsite?.enabled
                  ? `${offsite.encrypt ? "Encrypted copy" : "Copy"} in ${offsite.folder}${offsite.lastCopyAt ? ` · last ${formatWhen(offsite.lastCopyAt)}` : ""}`
                  : "A copy on another machine, in case this one dies"
              }
              chip={offsite?.enabled ? (offsite.lastError ? "Failed" : "Every backup") : "Off"}
              tone={offsite?.enabled ? (offsite.lastError ? "bad" : "ok") : "off"}
              action={
                offsite?.enabled
                  ? { label: copyNow.isPending ? "Copying…" : "Copy now", onClick: () => copyNow.mutate(), disabled: copyNow.isPending }
                  : { label: "Set up", onClick: () => setOffsiteOpen(true), disabled: !offsite }
              }
            />
          </Gallery>
          {offsite?.enabled ? (
            <button type="button" className="self-start pb-2 text-[13px] font-bold text-link hover:underline" onClick={() => setOffsiteOpen(true)}>
              Change where copies go
            </button>
          ) : null}
          {copyNow.error ?? offsite?.lastError ? <p role="alert" className="pb-2 text-[13px] font-semibold text-danger-ink">{copyNow.error ? (copyNow.error as Error).message : offsite?.lastError}</p> : null}
          {copyNow.data ? <p className="pb-2 text-[13px] font-semibold text-ok-ink">Copied to {copyNow.data.copiedTo}.</p> : null}
        </Card>
      </CardGrid>
      {offsiteOpen && offsite ? <OffsiteDialog saved={offsite} onOpenChange={setOffsiteOpen} /> : null}
      {scheduling ? <ScheduleDialog backend={backend} onOpenChange={setScheduling} /> : null}
      {picking ? (
        <RestorePicker
          unavailable={restoreUnavailable}
          onOpenChange={setPicking}
          onPick={(target) => {
            setPicking(false);
            setRestoreTarget(target);
          }}
        />
      ) : null}
      <AlertDialog open={restoreTarget !== null} onOpenChange={(open) => !open && setRestoreTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore this backup?</AlertDialogTitle>
            <AlertDialogDescription>
              {restoreTarget
                ? `Everything goes back to ${formatWhen(restoreTarget.createdAt)}: the database, apps and their data are replaced, your files stay as they are, then the server restarts.`
                : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {backup.restore.error ? <Notice tone="bad">{backup.restore.error}</Notice> : null}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-danger-fill text-white hover:brightness-110"
              disabled={backup.restore.isPending}
              onClick={(event) => {
                event.preventDefault();
                if (restoreTarget) void backend.actions.restoreBackup(restoreTarget.request).catch(() => undefined);
              }}
            >
              {backup.restore.isPending ? "Restoring…" : "Restore"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export function BackupAction({ backend }: { backend: SettingsBackend }) {
  const backup = backend.backup;
  const unavailable = backup.availability?.runNow.available === false;
  return (
    <button
      type="button"
      className={PRIMARY_BUTTON}
      disabled={unavailable || backup.runNow.isPending}
      onClick={() => void backend.actions.runBackupNow().catch(() => undefined)}
    >
      {backup.runNow.isPending ? "Backing up…" : "Back up now"}
    </button>
  );
}

/** "Restore…": backups on this server and on any plugged-in USB disk, newest first. */
function RestorePicker({
  unavailable,
  onOpenChange,
  onPick,
}: {
  unavailable: string | null;
  onOpenChange: (open: boolean) => void;
  onPick: (target: { request: SetupRestoreRequest; createdAt: string }) => void;
}) {
  const sources = useQuery({ queryKey: ["backup-sources"], queryFn: backupSourcesRequest });
  const newest = (list: SystemBackupSummary[]) => [...list].filter((b) => b.status === "completed").sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const groups = sources.data
    ? [
        { key: "server", title: "On this server", backups: newest(sources.data.server), request: (id: string): SetupRestoreRequest => ({ source: "server", backupId: id }) },
        ...sources.data.usb.map((drive) => ({
          key: drive.driveId,
          title: `On ${drive.name}`,
          backups: newest(drive.backups),
          request: (id: string): SetupRestoreRequest => ({ source: "usb", driveId: drive.driveId, backupId: id }),
        })),
      ].filter((group) => group.backups.length > 0)
    : [];
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[86vh] overflow-y-auto sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>Restore a backup</DialogTitle>
          <DialogDescription>From this server, or from a USB disk with a Backups/homeio folder, like one from another server.</DialogDescription>
        </DialogHeader>
        {unavailable ? <Notice tone="info">{unavailable}</Notice> : null}
        {sources.isLoading ? <p className="text-[14px] font-semibold text-fg-2">Looking for backups…</p> : null}
        {sources.error ? <Notice tone="bad">{errorText(sources.error)}</Notice> : null}
        {sources.data && groups.length === 0 ? (
          <p className="text-[14px] font-semibold text-fg-2">No backup on this server or on a USB disk. Plug in the disk that holds one: it shows here.</p>
        ) : null}
        {groups.map((group) => (
          <div key={group.key} className="flex flex-col">
            <span className="pb-1 text-[13px] font-bold text-fg-2">{group.title}</span>
            {group.backups.slice(0, 8).map((entry) => (
              <Row key={entry.id} icon="backup" label={capitalize(formatWhen(entry.createdAt) ?? entry.createdAt)} hint={`${formatSize(entry.sizeBytes)} · Homeio ${entry.appVersion}`}>
                <RowButton disabled={Boolean(unavailable)} onClick={() => onPick({ request: group.request(entry.id), createdAt: entry.createdAt })}>
                  Restore
                </RowButton>
              </Row>
            ))}
          </div>
        ))}
        <DialogFooter>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
            Close
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
