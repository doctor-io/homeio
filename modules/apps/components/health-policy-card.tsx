"use client";

import { useEffect, useState } from "react";
import {
  APP_HEALTH_DEFAULTS,
  RESTART_POLICIES,
  RESTART_POLICY_HINTS,
  RESTART_POLICY_LABELS,
  type AppHealth,
  type RestartPolicy,
} from "@/lib/shared/contracts/app-health";

type HealthPolicyCardProps = {
  appId: string;
};

const STATE_LABELS: Record<AppHealth["state"], string> = {
  unknown: "Not observed yet",
  healthy: "Healthy",
  restarting: "Restarting",
  unhealthy: "Unhealthy",
  stopped_by_policy: "Stopped after repeated crashes",
};

const STATE_TONES: Record<AppHealth["state"], string> = {
  unknown: "bg-fg-3",
  healthy: "bg-ok",
  restarting: "bg-warn",
  unhealthy: "bg-danger",
  stopped_by_policy: "bg-danger",
};

const MUTE_HOURS = 24;

export function HealthPolicyCard({ appId }: HealthPolicyCardProps) {
  const [health, setHealth] = useState<AppHealth | null>(null);
  const [policy, setPolicy] = useState<RestartPolicy>(APP_HEALTH_DEFAULTS.policy);
  // Annotated: APP_HEALTH_DEFAULTS is `as const`, so inference would pin these
  // to the literal types 5 and 10 and reject any other number.
  const [maxRestarts, setMaxRestarts] = useState<number>(APP_HEALTH_DEFAULTS.maxRestarts);
  const [windowMinutes, setWindowMinutes] = useState<number>(APP_HEALTH_DEFAULTS.windowMinutes);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const response = await fetch(`/api/v1/apps/${encodeURIComponent(appId)}/health`);
        if (!response.ok) throw new Error("failed");

        const json = (await response.json()) as { data: AppHealth };
        if (cancelled) return;

        setHealth(json.data);
        setPolicy(json.data.policy);
        setMaxRestarts(json.data.maxRestarts);
        setWindowMinutes(json.data.windowMinutes);
      } catch {
        if (!cancelled) setError("Could not read the restart policy for this app.");
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [appId]);

  async function save(overrides: Record<string, unknown> = {}) {
    setIsSaving(true);
    setError(null);

    try {
      const response = await fetch(`/api/v1/apps/${encodeURIComponent(appId)}/health`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ policy, maxRestarts, windowMinutes, ...overrides }),
      });
      if (!response.ok) throw new Error("failed");

      const json = (await response.json()) as { data: AppHealth };
      setHealth(json.data);
      setSavedAt(Date.now());
    } catch {
      setError("Could not save the restart policy.");
    } finally {
      setIsSaving(false);
    }
  }

  const isMuted = Boolean(health?.mutedUntil && new Date(health.mutedUntil) > new Date());
  const state = health?.state ?? "unknown";

  return (
    <section aria-label="Health and recovery" className="flex flex-col gap-3 rounded-[22px] bg-surface px-[18px] py-4 shadow-[var(--shadow-hairline)]">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-extrabold">Health and recovery</h2>
        <span className="flex items-center gap-1.5">
          <span aria-hidden="true" className={`size-2 rounded-full ${STATE_TONES[state]}`} />
          <span className="text-[13px] font-bold text-fg-2">{STATE_LABELS[state]}</span>
        </span>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="restart-policy" className="text-[13px] font-bold">
          Restart policy
        </label>
        <select
          id="restart-policy"
          value={policy}
          onChange={(event) => setPolicy(event.target.value as RestartPolicy)}
          className="h-11 cursor-pointer rounded-[14px] border border-line-strong bg-surface px-3 text-sm font-semibold text-fg outline-none focus:border-accent-fill focus:ring-[3px] focus:ring-ring/30"
        >
          {RESTART_POLICIES.map((value) => (
            <option key={value} value={value}>
              {RESTART_POLICY_LABELS[value]}
            </option>
          ))}
        </select>
        <p className="text-[13px] font-semibold text-fg-2">
          {RESTART_POLICY_HINTS[policy]}
        </p>
      </div>

      {/* A budget only means something once something can restart. */}
      {policy !== "no" && (
        <div className="flex gap-2">
          <div className="flex flex-1 flex-col gap-1.5">
            <label htmlFor="max-restarts" className="text-[13px] font-bold">
              Give up after
            </label>
            <input
              id="max-restarts"
              type="number"
              min={1}
              max={50}
              value={maxRestarts}
              onChange={(event) => setMaxRestarts(Number(event.target.value))}
              className="h-11 rounded-[14px] border border-line-strong bg-surface px-3 text-sm font-semibold text-fg outline-none focus:border-accent-fill focus:ring-[3px] focus:ring-ring/30"
            />
          </div>
          <div className="flex flex-1 flex-col gap-1.5">
            <label htmlFor="window-minutes" className="text-[13px] font-bold">
              restarts within (min)
            </label>
            <input
              id="window-minutes"
              type="number"
              min={1}
              max={1440}
              value={windowMinutes}
              onChange={(event) => setWindowMinutes(Number(event.target.value))}
              className="h-11 rounded-[14px] border border-line-strong bg-surface px-3 text-sm font-semibold text-fg outline-none focus:border-accent-fill focus:ring-[3px] focus:ring-ring/30"
            />
          </div>
        </div>
      )}

      {health && health.restartCount > 0 && (
        <p className="text-[13px] font-semibold text-fg-2">
          {health.restartCount} restart{health.restartCount === 1 ? "" : "s"} counted in the
          current window.
        </p>
      )}

      {error && (
        <p className="text-[13px] font-semibold text-danger-ink" role="alert">
          {error}
        </p>
      )}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void save()}
          disabled={isSaving}
          className="h-10 cursor-pointer rounded-full bg-accent-fill px-4 text-sm font-extrabold text-white transition-[filter] hover:brightness-110 disabled:opacity-60"
        >
          {isSaving ? "Saving…" : "Save policy"}
        </button>

        <button
          type="button"
          onClick={() =>
            void save({
              mutedUntil: isMuted
                ? null
                : new Date(Date.now() + MUTE_HOURS * 3_600_000).toISOString(),
            })
          }
          disabled={isSaving}
          className="h-10 cursor-pointer rounded-full bg-surface-2 px-4 text-sm font-bold text-fg transition-colors hover:bg-surface-3 disabled:opacity-60"
        >
          {/* Debugging an app means wanting the watchdog to stop interfering. */}
          {isMuted ? "Resume auto-heal" : `Mute for ${MUTE_HOURS} h`}
        </button>

        {savedAt !== null && !isSaving && !error && (
          <span className="text-[13px] font-bold text-ok-ink">Saved</span>
        )}
      </div>
    </section>
  );
}
