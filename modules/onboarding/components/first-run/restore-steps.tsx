"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { Check } from "@/components/icons/platform-icons";
import type { SetupBackupSources } from "@/lib/shared/contracts/onboarding";
import type { SystemBackupSummary, SystemRestoreOutcome } from "@/lib/shared/contracts/system";
import { cn } from "@/lib/utils";
import { formatFileSize } from "@/modules/files/components/file-manager-presenters";
import { RISE_340, StepError, StepFooter, errorMessage, sendJson } from "@/modules/onboarding/components/first-run/wizard-parts";
import { useEffect, useState } from "react";

// "Restore from a backup" and "Bringing Homeio back" from the setup boards: a
// side road off the welcome card, before any account exists.

/** A backup the wizard is restoring, as the restoring card needs it. */
export type StartedRestore = { restoreId: string; backup: SystemBackupSummary };

const RESTORES: { text: string; ok: boolean }[] = [
  { text: "Account and password", ok: true },
  { text: "Settings and scheduled tasks", ok: true },
  { text: "Apps and their data", ok: true },
  { text: "Your files: not in the backup, copy them back", ok: false },
];

/** "30 September 2026, 03:00", as on the canvas. */
function backupTitle(backup: SystemBackupSummary) {
  const date = new Date(backup.createdAt);
  const day = date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  return `${day}, ${date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}

function SourcePill({ icon, label, checked, onSelect }: { icon: HomeioIconName; label: string; checked: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onSelect}
      className={cn(
        "flex min-w-0 items-center gap-2.5 rounded-[18px] border-2 bg-surface px-3.5 py-3 text-left text-sm font-extrabold shadow-[var(--shadow-hairline)]",
        checked ? "border-accent-fill" : "border-transparent hover:border-line-strong",
      )}
    >
      <HomeioIcon name={icon} size={34} />
      <span className="truncate">{label}</span>
    </button>
  );
}

export function RestoreStep({
  next,
  onBack,
  onStarted,
}: {
  next: string;
  onBack: () => void;
  onStarted: (started: StartedRestore) => void;
}) {
  const [sources, setSources] = useState<SetupBackupSources | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [looking, setLooking] = useState(0);
  const [source, setSource] = useState<string>("server");
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/public/setup/backups")
      .then(async (response) => {
        const json = (await response.json().catch(() => ({}))) as { data?: SetupBackupSources; error?: string };
        if (!response.ok || !json.data) throw new Error(json.error ?? "Backups couldn’t be listed.");
        return json.data;
      })
      .then((data) => {
        if (cancelled) return;
        setSources(data);
        setLoadError(null);
      })
      .catch((reason) => !cancelled && setLoadError(errorMessage(reason, "Backups couldn’t be listed.")));
    return () => {
      cancelled = true;
    };
  }, [looking]);

  const drive = sources?.usb.find((entry) => entry.driveId === source) ?? null;
  const backups = source === "server" ? (sources?.server ?? []) : (drive?.backups ?? []);
  const chosen = backups.find((backup) => backup.id === picked) ?? backups[0] ?? null;
  const unavailable = sources && !sources.availability.available ? sources.availability.reason : null;

  async function restore() {
    if (!chosen) return;
    setBusy(true);
    setError(null);
    try {
      const body = drive ? { source: "usb", driveId: drive.driveId, backupId: chosen.id } : { source: "server", backupId: chosen.id };
      const started = await sendJson<{ data: { restoreId: string } }>("/api/public/setup/restore", "POST", body, "The restore couldn’t start.");
      onStarted({ restoreId: started.data.restoreId, backup: chosen });
    } catch (reason) {
      setError(errorMessage(reason, "The restore couldn’t start."));
      setBusy(false);
    }
  }

  return (
    <>
      <div className={cn("flex flex-col gap-3", RISE_340)}>
        <div role="radiogroup" aria-label="Where is the backup?" className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          <SourcePill icon="homeio-box" label="This server" checked={source === "server"} onSelect={() => setSource("server")} />
          {sources?.usb.length ? (
            sources.usb.map((entry) => (
              <SourcePill key={entry.driveId} icon="usb-drive" label={entry.name} checked={source === entry.driveId} onSelect={() => setSource(entry.driveId)} />
            ))
          ) : (
            <SourcePill icon="usb-drive" label="USB disk" checked={source === "usb"} onSelect={() => setSource("usb")} />
          )}
        </div>

        {sources === null && !loadError ? (
          <p className="text-sm font-semibold text-fg-2">Looking for backups…</p>
        ) : backups.length === 0 ? (
          <div className="flex flex-wrap items-center gap-3 rounded-[18px] bg-[var(--wizard-panel,var(--surface-2))] px-4 py-3.5">
            <span className="flex-1 text-sm font-semibold text-fg-2">
              {source === "server"
                ? "No backups on this server. Plug in the USB disk that has one."
                : drive
                  ? `No Homeio backups on ${drive.name}. They live in Backups/homeio.`
                  : "Plug in the USB disk with your backup, then look again."}
            </span>
            <button type="button" onClick={() => setLooking((count) => count + 1)} className="h-9 rounded-full bg-surface px-4 text-sm font-bold shadow-[var(--shadow-hairline)] hover:bg-surface-2">
              Look again
            </button>
          </div>
        ) : (
          <>
            <span className="mt-0.5 text-sm font-bold">Found on {drive ? drive.name : "this server"}</span>
            <div role="radiogroup" aria-label="Backups" className="flex flex-col gap-2">
              {backups.map((backup) => {
                const checked = chosen?.id === backup.id;
                return (
                  <button
                    key={backup.id}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    onClick={() => setPicked(backup.id)}
                    className={cn(
                      "flex items-center gap-3 rounded-[18px] border-2 bg-surface px-4 py-3 text-left shadow-[var(--shadow-hairline)]",
                      checked ? "border-accent-fill" : "border-transparent hover:border-line-strong",
                    )}
                  >
                    <span aria-hidden className={cn("size-5 shrink-0 rounded-full", checked ? "border-[6px] border-accent-fill" : "border-2 border-line-strong")} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-[15px] font-extrabold">{backupTitle(backup)}</span>
                      <span className="truncate text-[13px] font-semibold text-fg-2">
                        Homeio {backup.appVersion} · {backup.hostname}
                      </span>
                    </span>
                    <span className="text-sm font-extrabold">{formatFileSize(backup.sizeBytes)}</span>
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-1 gap-x-3.5 gap-y-1.5 rounded-[18px] bg-[var(--wizard-panel,var(--surface-2))] px-4 py-3.5 sm:grid-cols-2">
              {RESTORES.map((item) => (
                <span key={item.text} className={cn("flex items-center gap-2 text-[13.5px] font-bold", item.ok ? "text-fg" : "text-fg-2")}>
                  <span
                    aria-hidden
                    className={cn(
                      "flex size-[18px] shrink-0 items-center justify-center rounded-full text-[11px] font-black text-white",
                      item.ok ? "bg-[#16A34A]" : "bg-[#F59E0B]",
                    )}
                  >
                    {item.ok ? "✓" : "!"}
                  </span>
                  {item.text}
                </span>
              ))}
            </div>
          </>
        )}
      </div>
      {loadError ? <StepError>{loadError}</StepError> : null}
      {unavailable ? <StepError>{unavailable}</StepError> : null}
      {error ? <StepError>{error}</StepError> : null}
      <StepFooter next={next} onNext={() => void restore()} onBack={onBack} busy={busy} nextDisabled={!chosen || Boolean(unavailable)} />
    </>
  );
}

const STAGES = ["Checked the backup", "Restored files, account and settings", "Started the apps again", "Restarting Homeio", "Ready to sign in"];

/** Which of the stages above the restore script has reached. */
export function restoreStage(outcome: Pick<SystemRestoreOutcome, "status" | "step"> | null, reachable: boolean): number {
  if (outcome?.status === "completed") return reachable ? 4 : 3;
  switch (outcome?.step) {
    case "replacing-files":
    case "loading-database":
      return 1;
    case "restarting-apps":
      return 2;
    default:
      return 0;
  }
}

export function RestoringStep({ started, onBack }: { started: StartedRestore; onBack: () => void }) {
  const [outcome, setOutcome] = useState<SystemRestoreOutcome | null>(null);
  const [reachable, setReachable] = useState(true);

  useEffect(() => {
    let stopped = false;
    async function poll() {
      try {
        const response = await fetch(`/api/public/setup/restore-status?restoreId=${encodeURIComponent(started.restoreId)}`, { cache: "no-store" });
        if (!response.ok) throw new Error("not ready");
        const json = (await response.json()) as { data: SystemRestoreOutcome | null };
        if (stopped) return;
        setReachable(true);
        if (json.data) setOutcome(json.data);
        if (json.data?.status === "completed" || json.data?.status === "failed") return;
      } catch {
        // Homeio stops itself to restore, then the server restarts: no answer is the expected middle.
        if (!stopped) setReachable(false);
      }
      if (!stopped) window.setTimeout(poll, 2500);
    }
    void poll();
    return () => {
      stopped = true;
    };
  }, [started.restoreId]);

  const stage = restoreStage(outcome, reachable);
  const failed = outcome?.status === "failed";

  return (
    <>
      <ol className={cn("flex flex-col gap-2.5", RISE_340)}>
        {STAGES.map((label, index) => {
          const done = index < stage || (index === 4 && stage === 4);
          const now = index === stage && !done && !failed;
          return (
            <li key={label} className="flex items-center gap-3">
              <span
                className={cn(
                  "flex size-[26px] shrink-0 items-center justify-center rounded-full text-white",
                  done ? "bg-[#16A34A]" : now ? "bg-accent-fill" : "border-2 border-line-strong",
                )}
              >
                {done ? <Check className="size-[13px]" strokeWidth={3.4} /> : null}
                {now ? (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden className="animate-spin">
                    <path d="M12 3a9 9 0 1 1-9 9" />
                  </svg>
                ) : null}
              </span>
              <span className={cn("flex-1 text-[15px]", now ? "font-extrabold" : "font-semibold", !done && !now && "text-fg-2")}>{label}</span>
              <span className="text-[13px] font-semibold text-fg-2">
                {index === 0 && stage > 0 ? `${formatFileSize(started.backup.sizeBytes)} · intact` : ""}
              </span>
            </li>
          );
        })}
      </ol>
      <div role="progressbar" aria-label="Restoring" aria-valuemin={0} aria-valuemax={100} aria-valuenow={stage * 25} className="h-2 overflow-hidden rounded-full bg-surface-2">
        <div className="h-full rounded-full bg-accent-fill transition-[width] duration-500" style={{ width: `${Math.max(6, stage * 25)}%` }} />
      </div>
      {failed ? (
        <>
          <StepError>{outcome.message}</StepError>
          <StepFooter next="Choose another backup" onNext={onBack} />
        </>
      ) : stage === 4 ? (
        <StepFooter next="Sign in" onNext={() => window.location.assign("/login")} />
      ) : (
        <span className="text-sm font-semibold text-fg-2">
          {reachable
            ? "Keep the server plugged in; this page reconnects by itself when Homeio restarts."
            : "Homeio is offline while it restores and restarts. Keep the server plugged in; this page reconnects by itself."}
        </span>
      )}
    </>
  );
}
