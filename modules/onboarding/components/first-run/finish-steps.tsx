"use client";

import { AppTile } from "@/components/icons/homeio-icon";
import { Check, Clock } from "@/components/icons/platform-icons";
import type { StoreAppSummary } from "@/lib/shared/contracts/apps";
import { cn } from "@/lib/utils";
import { remoteAppHost, starterInstall, type FirstRunAnswers, type StarterInstall } from "@/modules/onboarding/components/first-run/first-run-model";
import { fetchStoreOperationSnapshot } from "@/modules/apps/hooks/useStoreOperation";
import { ChoiceCard, RISE_340, StepError, StepFooter, errorMessage } from "@/modules/onboarding/components/first-run/wizard-parts";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { fetchSystemBackupsRequest, saveBackupSettingsRequest } from "@/modules/settings/hooks/backend/api";
import { pickStarters } from "@/modules/apps/components/store/store-model";
import { useEffect, useState } from "react";

/** "Media", "Productivity": what an app is for, in a word from its store. */
function purpose(app: StoreAppSummary) {
  return app.categories[0] ?? "";
}

/** Starts one install; the route answers the operation id at the top level. */
async function startInstall(app: StoreAppSummary) {
  const response = await fetch(`/api/v1/store/apps/${encodeURIComponent(app.id)}/install`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  const json = (await response.json().catch(() => ({}))) as { operationId?: string; data?: { operationId?: string }; error?: string };
  if (!response.ok) throw new Error(json.error ?? `${app.name} couldn’t start installing.`);
  return json.operationId ?? json.data?.operationId ?? null;
}

type Tracked = { operationId: string | null; install: StarterInstall };

const POLL_MS = 1_500;
const SERVER_SLOTS = 3; // STORE_MAX_CONCURRENT_OPERATIONS by default

export function AppsStep({
  onBack,
  onDone,
  onInstalling,
  remoteDomain,
}: {
  onBack: () => void;
  onDone: (answers: FirstRunAnswers | null) => Promise<void>;
  onInstalling: (installing: boolean) => void;
  /** Set when step 3 turned on <name>.homeio.me: each picked app can be opened from outside. */
  remoteDomain?: string;
}) {
  const [apps, setApps] = useState<StoreAppSummary[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tracked, setTracked] = useState<Record<string, Tracked> | null>(null);
  const [exposed, setExposed] = useState<string[]>([]);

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

  // Polled, not streamed: the desktop already holds several event streams and
  // the browser allows six connections per host.
  const pendingKey = tracked
    ? Object.entries(tracked)
        .filter(([, t]) => t.operationId && (t.install.state === "waiting" || t.install.state === "running"))
        .map(([id]) => id)
        .join(",")
    : "";
  useEffect(() => {
    if (!pendingKey || !tracked) return;
    const timer = setInterval(() => {
      for (const [appId, t] of Object.entries(tracked)) {
        if (!t.operationId || t.install.state === "done" || t.install.state === "failed") continue;
        fetchStoreOperationSnapshot(t.operationId)
          .then((operation) => setTracked((current) => (current ? { ...current, [appId]: { ...current[appId], install: starterInstall(operation) } } : current)))
          .catch(() => undefined);
      }
    }, POLL_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restart only when the set of unfinished installs changes
  }, [pendingKey]);

  async function install() {
    setBusy(true);
    setError(null);
    const chosen = (apps ?? []).filter((app) => picked.includes(app.id));
    // Started one after another, then followed here: an install can take
    // minutes and carries on in the background once setup moves on.
    const next: Record<string, Tracked> = {};
    for (const app of chosen) {
      try {
        next[app.id] = { operationId: await startInstall(app), install: starterInstall(null) };
      } catch (reason) {
        next[app.id] = { operationId: null, install: { state: "failed", status: errorMessage(reason, "Couldn’t start"), percent: 100 } };
      }
    }
    const outside = exposed.filter((id) => picked.includes(id));
    if (remoteDomain && outside.length) {
      // Stored now; each app answers at its address once it is installed.
      await fetch("/api/v1/settings/remote-access", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ apps: outside }),
      }).catch(() => undefined);
    }
    setTracked(next);
    setBusy(false);
    onInstalling(true);
  }

  if (tracked) {
    const chosen = (apps ?? []).filter((app) => tracked[app.id]);
    const done = chosen.filter((app) => tracked[app.id].install.state === "done").length;
    return (
      <>
        <div className={cn("flex flex-col gap-3", RISE_340)}>
          <p role="status" className="flex flex-wrap items-center gap-2.5 text-sm font-bold text-fg-2">
            <span className="font-extrabold text-fg">
              {done} of {chosen.length} installed
            </span>
            {chosen.length > SERVER_SLOTS ? (
              <>
                <span aria-hidden>·</span>
                <span>Three at a time, the others wait their turn</span>
              </>
            ) : null}
          </p>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {(apps ?? []).map((app, index) => (
              <InstallCard key={app.id} app={app} install={tracked[app.id]?.install ?? null} index={index} />
            ))}
          </div>
        </div>
        <StepFooter next="Continue" onNext={() => void onDone({ apps: chosen.map((app) => app.name) })} />
      </>
    );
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
        {remoteDomain && picked.length ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-bold">
              Open from outside <span className="font-semibold text-fg-2">· off until you turn it on, always behind your sign-in</span>
            </span>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {(apps ?? [])
                .filter((app) => picked.includes(app.id))
                .map((app) => {
                  const on = exposed.includes(app.id);
                  return (
                    <div key={app.id} className="flex min-h-14 items-center gap-2.5 rounded-[18px] bg-hover px-3.5">
                      <AppTile src={app.logoUrl} size={26} />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="text-sm font-extrabold">{app.name}</span>
                        <span className="truncate font-mono text-xs text-fg-2">{remoteAppHost(app.id, remoteDomain)}</span>
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={on}
                        aria-label={`Open ${app.name} from outside`}
                        onClick={() => setExposed((current) => (on ? current.filter((id) => id !== app.id) : [...current, app.id]))}
                        className={cn("flex h-[26px] w-11 shrink-0 rounded-full p-[3px]", on ? "justify-end bg-accent-fill" : "justify-start bg-line-strong")}
                      >
                        <span className="size-5 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.25)]" />
                      </button>
                    </div>
                  );
                })}
            </div>
          </div>
        ) : null}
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
  // The Docker image has no pg_dump or systemd: a schedule there could never run.
  const [canBackUp, setCanBackUp] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchSystemBackupsRequest()
      .then((data) => {
        if (cancelled) return;
        setRoot(data.backupRoot);
        setCanBackUp(data.availability?.runNow?.available !== false);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  async function finish() {
    setBusy(true);
    setError(null);
    try {
      if (!canBackUp) {
        await onDone({ backup: "By hand" });
        return;
      }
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

/** One card of the "Installing your apps" view; unpicked apps fade back. */
function InstallCard({ app, install, index }: { app: StoreAppSummary; install: StarterInstall | null; index: number }) {
  const state = install?.state;
  return (
    <div
      aria-label={install ? `${app.name}: ${install.status}` : app.name}
      style={{ animationDelay: `${index * 60}ms` }}
      className={cn(
        "relative flex min-w-0 flex-col items-start gap-2.5 rounded-[22px] border-2 bg-surface p-4 shadow-[var(--shadow-hairline)] transition-colors",
        "animate-[homeio-wiz-rise_480ms_cubic-bezier(0.2,0.8,0.2,1)_both]",
        state === "running" ? "border-accent-fill" : state === "done" ? "border-ok" : state === "failed" ? "border-danger" : "border-transparent",
        !install && "opacity-40",
      )}
    >
      <span className="flex w-full items-center justify-between gap-2">
        <span className={cn("rounded-[14px]", state === "running" && "animate-[homeio-install-glow_1.6s_ease-in-out_infinite]")}>
          <AppTile src={app.logoUrl} size={44} />
        </span>
        {install ? (
          <span
            aria-hidden
            className={cn(
              "flex size-[22px] shrink-0 items-center justify-center rounded-full",
              state === "done" && "animate-homeio-badge-pop bg-ok text-white",
              state === "running" && "bg-accent-fill text-white",
              state === "failed" && "bg-danger text-white",
              state === "waiting" && "border-2 border-line-strong text-fg-2",
            )}
          >
            {state === "done" ? <Check className="size-3" strokeWidth={3.6} /> : null}
            {state === "running" ? <span className="animate-homeio-spin size-3 rounded-full border-2 border-white border-t-transparent" /> : null}
            {state === "waiting" ? <Clock className="size-3" strokeWidth={2.8} /> : null}
            {state === "failed" ? <span className="text-xs font-extrabold">!</span> : null}
          </span>
        ) : null}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-base font-extrabold">{app.name}</span>
        <span
          className={cn(
            "text-[13px] leading-snug font-semibold",
            state === "done" ? "text-ok-ink" : state === "running" ? "text-info-ink" : state === "failed" ? "text-danger-ink" : "text-fg-2",
          )}
        >
          {install ? install.status : purpose(app)}
        </span>
      </span>
      {install ? (
        <div
          role="progressbar"
          aria-label={app.name}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={install.percent}
          className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
        >
          <div
            style={{ width: `${install.percent}%` }}
            className={cn(
              "h-1.5 rounded-full transition-[width] duration-500",
              state === "done" ? "bg-ok" : state === "failed" ? "bg-danger" : "bg-accent-fill",
              state === "running" && "animate-homeio-sheen",
            )}
          />
        </div>
      ) : null}
    </div>
  );
}
