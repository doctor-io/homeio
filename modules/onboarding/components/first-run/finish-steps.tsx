"use client";

import { AppTile } from "@/components/icons/homeio-icon";
import { Check } from "@/components/icons/platform-icons";
import type { StoreAppSummary } from "@/lib/shared/contracts/apps";
import { cn } from "@/lib/utils";
import type { FirstRunAnswers } from "@/modules/onboarding/components/first-run/first-run-model";
import { ChoiceCard, RISE_340, StepError, StepFooter, errorMessage, sendJson } from "@/modules/onboarding/components/first-run/wizard-parts";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { fetchSystemBackupsRequest, saveBackupSettingsRequest } from "@/modules/settings/hooks/backend/api";
import { useEffect, useState } from "react";

const STARTERS = ["jellyfin", "immich", "nextcloud", "homeassistant", "vaultwarden", "adguardhome"];
const TILES = 6;

/** Well-known starters first, as on the canvas, then the catalog's own picks, then anything. */
export function pickStarters(apps: StoreAppSummary[], recommended: string[]): StoreAppSummary[] {
  const pool = apps.filter((app) => app.status === "not_installed");
  const squash = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  const find = (id: string) => pool.find((app) => app.id === id || squash(app.id) === squash(id) || squash(app.name) === squash(id));
  const chosen: StoreAppSummary[] = [];
  for (const id of [...STARTERS, ...recommended]) {
    const app = find(id);
    if (app && !chosen.includes(app)) chosen.push(app);
    if (chosen.length === TILES) return chosen;
  }
  for (const app of pool) {
    if (chosen.length === TILES) break;
    if (!chosen.includes(app)) chosen.push(app);
  }
  return chosen;
}

/** "Media", "Productivity": what an app is for, in a word from its store. */
function purpose(app: StoreAppSummary) {
  return app.categories[0] ?? "";
}

export function AppsStep({ onBack, onDone }: { onBack: () => void; onDone: (answers: FirstRunAnswers | null) => Promise<void> }) {
  const [apps, setApps] = useState<StoreAppSummary[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/store/apps")
      .then((response) => (response.ok ? (response.json() as Promise<{ data: StoreAppSummary[]; meta?: { recommendedAppIds?: string[] } }>) : null))
      .then((json) => !cancelled && setApps(json ? pickStarters(json.data ?? [], json.meta?.recommendedAppIds ?? []) : []))
      .catch(() => !cancelled && setApps([]));
    return () => {
      cancelled = true;
    };
  }, []);

  function toggle(id: string) {
    setPicked((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));
  }

  async function install() {
    setBusy(true);
    setError(null);
    try {
      const chosen = (apps ?? []).filter((app) => picked.includes(app.id));
      // Started, not awaited to the end: an install can take minutes, and it
      // carries on in the background while setup finishes.
      for (const app of chosen) {
        await sendJson(`/api/v1/store/apps/${encodeURIComponent(app.id)}/install`, "POST", {}, `${app.name} couldn’t start installing.`);
      }
      await onDone({ apps: chosen.map((app) => app.name) });
    } catch (reason) {
      setError(errorMessage(reason, "The install couldn’t start."));
      setBusy(false);
    }
  }

  return (
    <>
      <div className={cn("flex flex-col gap-3", RISE_340)}>
        {apps === null ? (
          <p className="text-sm font-semibold text-fg-2">Opening the App Store…</p>
        ) : apps.length === 0 ? (
          <p className="text-sm font-semibold text-fg-2">The App Store isn’t ready yet. Skip this: it’s on the taskbar once setup is done.</p>
        ) : (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {apps.map((app) => (
              <ChoiceCard
                key={app.id}
                role="checkbox"
                checked={picked.includes(app.id)}
                onSelect={() => toggle(app.id)}
                logo={<AppTile src={app.logoUrl} size={44} />}
                title={app.name}
                detail={purpose(app)}
              />
            ))}
          </div>
        )}
        {error ? <StepError>{error}</StepError> : null}
      </div>
      <StepFooter
        next={picked.length ? `Install ${picked.length} ${picked.length === 1 ? "app" : "apps"}` : "Continue"}
        onNext={() => void install()}
        busy={busy}
        onBack={onBack}
        onSkip={() => void onDone(null)}
      />
    </>
  );
}

type Frequency = "daily" | "weekly" | "manual";

const FREQUENCIES: { id: Frequency; label: string; detail: string }[] = [
  { id: "daily", label: "Every night", detail: "At 03:00" },
  { id: "weekly", label: "Every week", detail: "Sunday at 03:00" },
  { id: "manual", label: "By hand", detail: "Only when I ask" },
];

const KEEP = 7;

export function BackupStep({ onBack, onDone }: { onBack: () => void; onDone: (answers: FirstRunAnswers) => Promise<void> }) {
  const [frequency, setFrequency] = useState<Frequency>("daily");
  const [root, setRoot] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchSystemBackupsRequest()
      .then((data) => !cancelled && setRoot(data.backupRoot))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  async function finish() {
    setBusy(true);
    setError(null);
    try {
      await saveBackupSettingsRequest({
        enabled: frequency !== "manual",
        frequency: frequency === "weekly" ? "weekly" : "daily",
        dayOfWeek: "sunday",
        time: "03:00",
        retentionCount: KEEP,
      });
      const choice = FREQUENCIES.find((entry) => entry.id === frequency)!;
      await onDone({ backup: frequency === "manual" ? "By hand" : `${choice.label}, keep ${KEEP}` });
    } catch (reason) {
      setError(errorMessage(reason, "The backup schedule couldn’t be saved."));
      setBusy(false);
    }
  }

  const facts = [
    { k: "Keep", v: `Last ${KEEP} backups` },
    { k: "Runs", v: frequency === "manual" ? "When you ask" : "At 03:00" },
    { k: "Saved to", v: root ?? "—" },
  ];

  return (
    <>
      <div className={cn("flex flex-col gap-3.5", RISE_340)}>
        <div role="radiogroup" aria-label="How often" className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {FREQUENCIES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="radio"
              aria-checked={frequency === entry.id}
              onClick={() => setFrequency(entry.id)}
              className={cn(
                "flex flex-col items-start gap-1 rounded-[20px] border-2 bg-surface p-4 text-left shadow-[var(--shadow-hairline)]",
                frequency === entry.id ? "border-accent-fill" : "border-transparent hover:border-line-strong",
              )}
            >
              <span className="text-base font-extrabold">{entry.label}</span>
              <span className="text-[13px] font-medium text-fg-2">{entry.detail}</span>
            </button>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {facts.map((fact) => (
            <span key={fact.k} className="flex min-w-0 flex-col gap-0.5 rounded-[18px] bg-[rgba(17,19,24,0.04)] px-4 py-3.5 dark:bg-white/5">
              <span className="text-[12.5px] font-bold text-fg-2">{fact.k}</span>
              <span className="truncate text-[15px] font-extrabold">{fact.v}</span>
            </span>
          ))}
        </div>
        {error ? <StepError>{error}</StepError> : null}
      </div>
      <StepFooter next="Finish" onNext={() => void finish()} busy={busy} onBack={onBack} />
    </>
  );
}

export function DoneArt() {
  return (
    <span className="flex size-16 items-center justify-center rounded-full bg-[#16A34A] text-white shadow-[0_10px_30px_rgba(22,163,74,0.35)]">
      <Check className="size-[30px]" strokeWidth={3} />
    </span>
  );
}

export function DoneStep({ answers, onOpen }: { answers: FirstRunAnswers; onOpen: () => void }) {
  // After a reload the name is no longer in memory; the session still has it.
  const { data: user } = useCurrentUser();
  const name = answers.username ?? user?.username ?? "Your account";
  const twoFactor = answers.twoFactor ?? user?.twoFactor?.enabled ?? false;
  const rows = [
    { k: "Account", v: `${name}${twoFactor ? " · two-factor on" : ""}` },
    { k: "Time zone", v: answers.timezone ?? "Unchanged" },
    { k: "App data", v: answers.storage ?? "Unchanged" },
    { k: "Remote access", v: answers.remote ?? "Home only" },
    { k: "Phone", v: answers.phone ? "Pairing code shown" : "Not yet" },
    { k: "Backups", v: answers.backup ?? "By hand" },
  ];
  return (
    <>
      <div className={cn("grid grid-cols-1 gap-2 sm:grid-cols-2", RISE_340)}>
        {rows.map((row) => (
          <span key={row.k} className="flex min-w-0 flex-col gap-0.5 rounded-[18px] bg-[rgba(17,19,24,0.04)] px-4 py-3.5 dark:bg-white/5">
            <span className="text-[12.5px] font-bold text-fg-2">{row.k}</span>
            <span className="truncate text-[15px] font-extrabold">{row.v}</span>
          </span>
        ))}
      </div>
      <StepFooter next="Open my desktop" onNext={onOpen} />
    </>
  );
}

export function doneLead(answers: FirstRunAnswers) {
  const apps = answers.apps ?? [];
  if (apps.length === 0) return "Everything here can be changed later in Settings.";
  const names = apps.length === 1 ? apps[0] : `${apps.slice(0, -1).join(", ")} and ${apps.at(-1)}`;
  return `${names} ${apps.length === 1 ? "is" : "are"} still installing; ${apps.length === 1 ? "it appears" : "they appear"} in your apps when done.`;
}
