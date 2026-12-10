"use client";

import { AppTile, HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { nextCronRun } from "@/lib/shared/cron";
import { SHELL_COMMAND_ALLOWLIST, type ScheduledTaskConfig, type ScheduledTaskType } from "@/lib/shared/contracts/scheduled-tasks";
import { cn } from "@/lib/utils";
import { useInstalledApps } from "@/modules/apps/hooks/useInstalledApps";
import { FIELD, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON, errorText } from "@/modules/settings/components/settings-parts";
import { useScheduledTasks } from "@/modules/settings/hooks/useScheduledTasks";
import { useState } from "react";

// "New scheduled task" from the system tools boards: what, when, in words.

type Kind = "restart-app" | "backup" | "pull-images" | "command";

const KINDS: { id: Kind; label: string; icon: HomeioIconName }[] = [
  { id: "restart-app", label: "Restart an app", icon: "auto-heal" },
  { id: "backup", label: "Run a backup", icon: "backup" },
  { id: "pull-images", label: "Update app images", icon: "apps" },
  { id: "command", label: "Run a command", icon: "terminal-tool" },
];

type Frequency = "day" | "week" | "month" | "custom";

const FREQUENCIES: { id: Frequency; label: string }[] = [
  { id: "day", label: "Every day" },
  { id: "week", label: "Every week" },
  { id: "month", label: "Every month" },
  { id: "custom", label: "Custom (cron)" },
];

/** Monday first, as the board shows them; cron counts Sunday as 0. */
const WEEK: { label: string; name: string; cron: number }[] = [
  { label: "Mo", name: "Monday", cron: 1 },
  { label: "Tu", name: "Tuesday", cron: 2 },
  { label: "We", name: "Wednesday", cron: 3 },
  { label: "Th", name: "Thursday", cron: 4 },
  { label: "Fr", name: "Friday", cron: 5 },
  { label: "Sa", name: "Saturday", cron: 6 },
  { label: "Su", name: "Sunday", cron: 0 },
];

const OWN_SCRIPT = "__script";

export type Schedule = { frequency: Frequency; days: number[]; dayOfMonth: number; time: string; cron: string };

export function cronFor(schedule: Schedule) {
  if (schedule.frequency === "custom") return schedule.cron.trim();
  const [hour, minute] = schedule.time.split(":").map((part) => Number(part) || 0);
  if (schedule.frequency === "day") return `${minute} ${hour} * * *`;
  if (schedule.frequency === "month") return `${minute} ${hour} ${schedule.dayOfMonth} * *`;
  const days = [...schedule.days].sort((a, b) => a - b);
  return `${minute} ${hour} * * ${days.length > 0 ? days.join(",") : "*"}`;
}

function joinWords(words: string[]) {
  return words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** "Every Monday and Thursday at 04:30 · next run Thursday 2 October · 30 4 * * 1,4". */
export function describeTaskSchedule(schedule: Schedule, now = new Date()) {
  const cron = cronFor(schedule);
  let words: string;
  if (schedule.frequency === "day") words = `Every day at ${schedule.time}`;
  else if (schedule.frequency === "month") words = `On day ${schedule.dayOfMonth} of every month at ${schedule.time}`;
  else if (schedule.frequency === "week") {
    const names = WEEK.filter((day) => schedule.days.includes(day.cron)).map((day) => day.name);
    words = names.length === 7 || names.length === 0 ? `Every day at ${schedule.time}` : `Every ${joinWords(names)} at ${schedule.time}`;
  } else words = "On your own schedule";
  const next = cron ? nextCronRun(cron, now) : null;
  const nextText = next
    ? `next run ${next.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}`
    : null;
  return [words, nextText, cron].filter(Boolean).join(" · ");
}

function labelFor(kind: Kind, appName: string | null, command: string) {
  if (kind === "restart-app") return `Restart ${appName ?? "an app"}`;
  if (kind === "backup") return "Back up Homeio";
  if (kind === "pull-images") return "Update app images";
  return command === OWN_SCRIPT ? "Run my script" : command;
}

export function NewTaskDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { createTask, runNow } = useScheduledTasks();
  const { data: apps = [] } = useInstalledApps();
  const [kind, setKind] = useState<Kind>("restart-app");
  const [appId, setAppId] = useState("");
  const [command, setCommand] = useState<string>(SHELL_COMMAND_ALLOWLIST[0]);
  const [script, setScript] = useState("");
  const [schedule, setSchedule] = useState<Schedule>({ frequency: "week", days: [1, 4], dayOfMonth: 1, time: "04:30", cron: "0 3 * * *" });
  const [saving, setSaving] = useState<"save" | "run" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const app = apps.find((entry) => entry.id === (appId || apps[0]?.id));
  const cron = cronFor(schedule);
  const ready =
    cron.split(/\s+/).length === 5 &&
    nextCronRun(cron, new Date()) !== null &&
    (kind !== "restart-app" || Boolean(app)) &&
    (kind !== "command" || command !== OWN_SCRIPT || script.trim().length > 0);

  function task(): { taskType: ScheduledTaskType; taskConfig: ScheduledTaskConfig } {
    if (kind === "restart-app") return { taskType: "restart-app", taskConfig: { type: "restart-app", appId: app!.id, appName: app!.name } };
    if (kind === "backup") return { taskType: "backup", taskConfig: { type: "backup" } };
    if (kind === "pull-images") return { taskType: "pull-images", taskConfig: { type: "pull-images" } };
    if (command === OWN_SCRIPT) return { taskType: "script", taskConfig: { type: "script", script } };
    return { taskType: "shell", taskConfig: { type: "shell", command } };
  }

  async function save(runOnce: boolean) {
    if (!ready) return;
    setSaving(runOnce ? "run" : "save");
    setError(null);
    try {
      const created = await createTask({ label: labelFor(kind, app?.name ?? null, command), ...task(), cronExpression: cron, enabled: true });
      if (runOnce) await runNow(created.id);
      onOpenChange(false);
    } catch (reason) {
      setError(errorText(reason, "The task couldn’t be saved."));
    } finally {
      setSaving(null);
    }
  }

  const toggleDay = (day: number) =>
    setSchedule((current) => ({
      ...current,
      days: current.days.includes(day) ? current.days.filter((entry) => entry !== day) : [...current.days, day],
    }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="max-h-[90vh] gap-[18px] overflow-y-auto p-7 pb-6 font-sans sm:max-w-[620px]">
        <div className="flex items-center gap-3.5">
          <HomeioIcon name="scheduled-tasks" size={56} />
          <div className="flex min-w-0 flex-col gap-1">
            <DialogTitle className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">New scheduled task</DialogTitle>
            <DialogDescription className="text-[15px] font-medium text-fg-2">
              Homeio runs it for you, even when nobody is signed in.
            </DialogDescription>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-sm font-extrabold">What should it do?</span>
          <div role="radiogroup" aria-label="What should it do?" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {KINDS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={kind === item.id}
                onClick={() => setKind(item.id)}
                className={cn(
                  "flex flex-col items-center gap-2 rounded-[18px] border-2 px-2 py-3.5 text-center text-sm font-extrabold",
                  kind === item.id ? "border-accent-fill bg-accent-soft" : "border-line hover:bg-hover",
                )}
              >
                <HomeioIcon name={item.icon} size={40} />
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {kind === "restart-app" ? (
          <label className="flex flex-col gap-2 text-sm font-extrabold">
            App
            {apps.length === 0 ? (
              <span className="text-[13px] font-semibold text-fg-2">No app installed yet.</span>
            ) : (
              <span className="relative flex items-center">
                <span className="pointer-events-none absolute left-3">
                  <AppTile src={app?.logoUrl ?? null} size={28} fallback={<HomeioIcon name="apps" size={20} />} />
                </span>
                <select value={app?.id ?? ""} onChange={(event) => setAppId(event.target.value)} className={cn(FIELD, "h-12 pl-[52px] text-[15px]")}>
                  {apps.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name}
                    </option>
                  ))}
                </select>
              </span>
            )}
          </label>
        ) : null}

        {kind === "command" ? (
          <div className="flex flex-col gap-2">
            <label className="flex flex-col gap-2 text-sm font-extrabold">
              Command
              <select value={command} onChange={(event) => setCommand(event.target.value)} className={cn(FIELD, "h-12 font-mono text-[13px]")}>
                {SHELL_COMMAND_ALLOWLIST.map((entry) => (
                  <option key={entry} value={entry}>
                    {entry}
                  </option>
                ))}
                <option value={OWN_SCRIPT}>My own bash script…</option>
              </select>
            </label>
            {command === OWN_SCRIPT ? (
              <textarea
                aria-label="Bash script"
                rows={5}
                spellCheck={false}
                value={script}
                onChange={(event) => setScript(event.target.value)}
                placeholder={"#!/bin/bash\n# your commands here"}
                className={cn(FIELD, "h-auto py-2.5 font-mono text-[13px] font-medium")}
              />
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-col gap-2.5">
          <span className="text-sm font-extrabold">When?</span>
          <div className="flex flex-wrap gap-2">
            {FREQUENCIES.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={schedule.frequency === item.id}
                onClick={() => setSchedule((current) => ({ ...current, frequency: item.id }))}
                className={cn(
                  "h-9 rounded-full px-4 text-sm font-bold shadow-[var(--shadow-hairline)]",
                  schedule.frequency === item.id ? "bg-fg text-bg" : "bg-surface hover:bg-surface-2",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
          {schedule.frequency === "custom" ? (
            <input
              aria-label="Cron schedule"
              value={schedule.cron}
              onChange={(event) => setSchedule((current) => ({ ...current, cron: event.target.value }))}
              placeholder="minute hour day month weekday"
              className={cn(FIELD, "h-12 font-mono")}
            />
          ) : (
            <div className="flex flex-wrap items-center gap-1.5">
              {schedule.frequency === "week"
                ? WEEK.map((day) => (
                    <button
                      key={day.cron}
                      type="button"
                      aria-label={day.name}
                      aria-pressed={schedule.days.includes(day.cron)}
                      onClick={() => toggleDay(day.cron)}
                      className={cn(
                        "size-10 rounded-full text-sm font-extrabold",
                        schedule.days.includes(day.cron) ? "bg-accent-fill text-white" : "bg-surface-2 text-fg hover:bg-surface-3",
                      )}
                    >
                      {day.label}
                    </button>
                  ))
                : null}
              {schedule.frequency === "month" ? (
                <select
                  aria-label="Day of the month"
                  value={schedule.dayOfMonth}
                  onChange={(event) => setSchedule((current) => ({ ...current, dayOfMonth: Number(event.target.value) }))}
                  className={cn(FIELD, "h-10 w-auto")}
                >
                  {Array.from({ length: 28 }, (_, index) => index + 1).map((day) => (
                    <option key={day} value={day}>
                      Day {day}
                    </option>
                  ))}
                </select>
              ) : null}
              <span className="flex-1" />
              <input
                type="time"
                aria-label="Time"
                value={schedule.time}
                onChange={(event) => setSchedule((current) => ({ ...current, time: event.target.value || current.time }))}
                className={cn(FIELD, "h-10 w-auto font-extrabold tabular-nums")}
              />
            </div>
          )}
          <span className="text-[13px] font-semibold text-fg-2">{describeTaskSchedule(schedule)}</span>
        </div>

        <p className="flex items-center gap-3 rounded-[16px] bg-bg px-3.5 py-3 text-[13px] font-semibold text-fg-2">
          <HomeioIcon name="do-not-disturb" size={28} />
          If it fails, Homeio tells you: a notification here, and by email if it is on.
        </p>

        {error ? <Notice tone="bad">{error}</Notice> : null}

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={!ready || saving !== null}
            onClick={() => void save(true)}
            className="text-sm font-bold text-link hover:underline disabled:opacity-50 disabled:hover:no-underline"
          >
            {saving === "run" ? "Saving and running…" : "Run it once now"}
          </button>
          <span className="flex-1" />
          <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
            Cancel
          </button>
          <button type="button" className={PRIMARY_BUTTON} disabled={!ready || saving !== null} onClick={() => void save(false)}>
            {saving === "save" ? "Saving…" : "Save task"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
