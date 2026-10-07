"use client";

import type { HomeioIconName } from "@/components/icons/icon-assets";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  CRON_PRESETS,
  SHELL_COMMAND_ALLOWLIST,
  type ScheduledTaskConfig,
  type ScheduledTaskRecord,
  type ScheduledTaskType,
} from "@/lib/shared/contracts/scheduled-tasks";
import { useInstalledApps } from "@/modules/apps/hooks/useInstalledApps";
import { useScheduledTasks } from "@/modules/settings/hooks/useScheduledTasks";
import {
  Card,
  CardGrid,
  Chip,
  Field,
  FIELD,
  Hero,
  LogBlock,
  Notice,
  PRIMARY_BUTTON,
  Row,
  RowSwitch,
  SECONDARY_BUTTON,
  errorText,
  type HeroChip,
  type Tone,
} from "@/modules/settings/components/settings-parts";
import { formatWhen } from "@/modules/settings/components/settings-model";
import { cn } from "@/lib/utils";
import { useState } from "react";

const TYPES: Record<ScheduledTaskType, { label: string; icon: HomeioIconName }> = {
  shell: { label: "command", icon: "terminal-tool" },
  script: { label: "bash script", icon: "category-developer" },
  "restart-app": { label: "app action", icon: "auto-heal" },
  backup: { label: "backup", icon: "backup" },
  "pull-images": { label: "pull images", icon: "apps" },
};

const TYPE_NAMES: Record<ScheduledTaskType, string> = {
  shell: "Run a command",
  script: "Run a bash script",
  "restart-app": "Restart an app",
  backup: "Back up Homeio",
  "pull-images": "Pull Docker images",
};

/** "Every night at 03:00" for the presets, the cron line otherwise. */
export function describeCron(cron: string) {
  const known: Record<string, string> = {
    "0 * * * *": "Every hour",
    "0 3 * * *": "Every night at 03:00",
    "0 3 * * 0": "Every Sunday at 03:00",
    "0 3 1 * *": "1st of the month at 03:00",
  };
  return known[cron] ?? cron;
}

function taskState(task: ScheduledTaskRecord): { chip: string; tone: Tone } {
  if (!task.enabled) return { chip: "Off", tone: "off" };
  if (task.lastRunStatus === "error") return { chip: "Failed", tone: "bad" };
  if (task.lastRunStatus === "success") return { chip: "Last run OK", tone: "ok" };
  const next = formatWhen(task.nextRunAt);
  return { chip: next ? `Next ${next}` : "Waiting", tone: "info" };
}

type Draft = {
  label: string;
  taskType: ScheduledTaskType;
  shellCommand: string;
  script: string;
  appId: string;
  cronPreset: string;
  customCron: string;
};

const EMPTY: Draft = {
  label: "",
  taskType: "shell",
  shellCommand: SHELL_COMMAND_ALLOWLIST[0],
  script: "",
  appId: "",
  cronPreset: CRON_PRESETS[1].value,
  customCron: "0 3 * * *",
};

function NewTaskDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { createTask } = useScheduledTasks();
  const { data: apps = [] } = useInstalledApps();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const patch = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));
  const cron = draft.cronPreset === "custom" ? draft.customCron.trim() : draft.cronPreset;
  const ready =
    draft.label.trim().length > 0 &&
    cron.length > 0 &&
    (draft.taskType !== "script" || draft.script.trim().length > 0) &&
    (draft.taskType !== "restart-app" || draft.appId.length > 0);

  function config(): ScheduledTaskConfig {
    if (draft.taskType === "shell") return { type: "shell", command: draft.shellCommand as (typeof SHELL_COMMAND_ALLOWLIST)[number] };
    if (draft.taskType === "script") return { type: "script", script: draft.script };
    if (draft.taskType === "restart-app") {
      return { type: "restart-app", appId: draft.appId, appName: apps.find((app) => app.id === draft.appId)?.name ?? draft.appId };
    }
    if (draft.taskType === "backup") return { type: "backup" };
    return { type: "pull-images" };
  }

  async function save() {
    if (!ready) return;
    setSaving(true);
    setError(null);
    try {
      await createTask({ label: draft.label.trim(), taskType: draft.taskType, taskConfig: config(), cronExpression: cron, enabled: true });
      setDraft(EMPTY);
      onOpenChange(false);
    } catch (reason) {
      setError(errorText(reason, "The task couldn’t be created."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[86vh] overflow-y-auto sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>New task</DialogTitle>
          <DialogDescription>Homeio runs it on the schedule you pick, and keeps what it printed last.</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3.5"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Field label="Name">
            <input autoFocus className={FIELD} value={draft.label} onChange={(event) => patch({ label: event.target.value })} placeholder="Clean Docker images" />
          </Field>
          <Field label="What it does">
            <select className={FIELD} value={draft.taskType} onChange={(event) => patch({ taskType: event.target.value as ScheduledTaskType })}>
              {(Object.keys(TYPE_NAMES) as ScheduledTaskType[]).map((type) => (
                <option key={type} value={type}>
                  {TYPE_NAMES[type]}
                </option>
              ))}
            </select>
          </Field>
          {draft.taskType === "shell" ? (
            <Field label="Command">
              <select className={cn(FIELD, "font-mono text-[13px]")} value={draft.shellCommand} onChange={(event) => patch({ shellCommand: event.target.value })}>
                {SHELL_COMMAND_ALLOWLIST.map((command) => (
                  <option key={command} value={command}>
                    {command}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          {draft.taskType === "script" ? (
            <Field label="Bash script" hint="Runs with bash -c and stops after 2 minutes.">
              <textarea
                rows={6}
                spellCheck={false}
                className={cn(FIELD, "h-auto py-2.5 font-mono text-[13px] font-medium")}
                value={draft.script}
                onChange={(event) => patch({ script: event.target.value })}
                placeholder={"#!/bin/bash\n# your commands here"}
              />
            </Field>
          ) : null}
          {draft.taskType === "restart-app" ? (
            <Field label="App">
              <select className={FIELD} value={draft.appId} onChange={(event) => patch({ appId: event.target.value })}>
                <option value="">Choose an app…</option>
                {apps.map((app) => (
                  <option key={app.id} value={app.id}>
                    {app.name}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          <Field label="When" hint={draft.cronPreset === "custom" ? "Minute, hour, day of the month, month, day of the week." : undefined}>
            <select className={FIELD} value={draft.cronPreset} onChange={(event) => patch({ cronPreset: event.target.value })}>
              {CRON_PRESETS.map((preset) => (
                <option key={preset.value} value={preset.value}>
                  {preset.value === "custom" ? "Custom schedule…" : describeCron(preset.value)}
                </option>
              ))}
            </select>
          </Field>
          {draft.cronPreset === "custom" ? (
            <input aria-label="Cron schedule" className={cn(FIELD, "font-mono")} value={draft.customCron} onChange={(event) => patch({ customCron: event.target.value })} />
          ) : null}
          {error ? <Notice tone="bad">{error}</Notice> : null}
          <DialogFooter>
            <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
              Cancel
            </button>
            <button type="submit" className={PRIMARY_BUTTON} disabled={!ready || saving}>
              {saving ? "Creating…" : "Create task"}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function TaskDialog({ task, onOpenChange }: { task: ScheduledTaskRecord; onOpenChange: (open: boolean) => void }) {
  const { updateTask, deleteTask, runNow } = useScheduledTasks();
  const [busy, setBusy] = useState<"run" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function act(kind: "run" | "delete") {
    setBusy(kind);
    setError(null);
    try {
      if (kind === "run") await runNow(task.id);
      else {
        await deleteTask(task.id);
        onOpenChange(false);
      }
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[86vh] overflow-y-auto sm:max-w-[560px]">
        <DialogHeader className="pr-10">
          <DialogTitle>{task.label}</DialogTitle>
          <DialogDescription>
            {describeCron(task.cronExpression)} · {TYPES[task.taskType].label}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col">
          <Row icon={TYPES[task.taskType].icon} label="Runs on schedule" hint={task.nextRunAt ? `Next ${formatWhen(task.nextRunAt)}` : "Not scheduled"}>
            <RowSwitch label="Runs on schedule" checked={task.enabled} onChange={(enabled) => void updateTask(task.id, { enabled }).catch((reason: unknown) => setError(errorText(reason)))} />
          </Row>
          <Row icon="clock" label="Last run" hint={task.lastRunAt ? formatWhen(task.lastRunAt) : "Never ran"}>
            {task.lastRunStatus ? <Chip tone={task.lastRunStatus === "error" ? "bad" : "ok"}>{task.lastRunStatus === "error" ? "Failed" : "OK"}</Chip> : null}
          </Row>
        </div>
        {task.lastRunOutput ? <LogBlock className="max-h-56 overflow-y-auto">{task.lastRunOutput}</LogBlock> : null}
        {error ? <Notice tone="bad">{error}</Notice> : null}
        <DialogFooter className="sm:justify-between">
          <button type="button" className={cn(SECONDARY_BUTTON, "text-danger-ink")} disabled={busy !== null} onClick={() => void act("delete")}>
            {busy === "delete" ? "Deleting…" : "Delete"}
          </button>
          <button type="button" className={PRIMARY_BUTTON} disabled={busy !== null} onClick={() => void act("run")}>
            {busy === "run" ? "Running…" : "Run now"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function TasksSection({ creating, onCreatingChange }: { creating: boolean; onCreatingChange: (open: boolean) => void }) {
  const { tasks, isLoading } = useScheduledTasks();
  const [openId, setOpenId] = useState<string | null>(null);
  const shown = tasks.find((task) => task.id === openId) ?? null;

  const ok = tasks.filter((task) => task.lastRunStatus === "success").length;
  const failed = tasks.filter((task) => task.lastRunStatus === "error").length;
  const next = tasks
    .filter((task) => task.enabled && task.nextRunAt)
    .sort((a, b) => Date.parse(a.nextRunAt!) - Date.parse(b.nextRunAt!))[0];
  const lastWithOutput = [...tasks]
    .filter((task) => task.lastRunOutput && task.lastRunAt)
    .sort((a, b) => Date.parse(b.lastRunAt!) - Date.parse(a.lastRunAt!))[0];

  const chips: HeroChip[] = [
    ...(ok ? [{ text: `${ok} ran fine`, tone: "ok" as const }] : []),
    ...(failed ? [{ text: `${failed} failed`, tone: "bad" as const }] : []),
  ];

  return (
    <>
      <Hero
        label="Scheduled tasks"
        icon="scheduled-tasks"
        title={tasks.length === 1 ? "1 task" : `${tasks.length} tasks`}
        sub={next ? `Next: ${next.label}, ${formatWhen(next.nextRunAt)}` : isLoading ? "Reading the tasks…" : "Nothing scheduled yet"}
        chips={chips}
      />
      <CardGrid>
        <Card title="Tasks" wide>
          {tasks.length === 0 ? (
            <Row icon="scheduled-tasks" label="No tasks yet" hint="Clean images, restart an app or run a script on a schedule." />
          ) : (
            tasks.map((task) => {
              const state = taskState(task);
              return (
                <button key={task.id} type="button" onClick={() => setOpenId(task.id)} className="-mx-2 rounded-xl px-2 text-left hover:bg-hover">
                  <Row icon={TYPES[task.taskType].icon} label={task.label} hint={`${describeCron(task.cronExpression)} · ${TYPES[task.taskType].label}`}>
                    <Chip tone={state.tone}>{state.chip}</Chip>
                  </Row>
                </button>
              );
            })
          )}
        </Card>
        {lastWithOutput ? (
          <Card title={`Last output · ${lastWithOutput.label}`} wide>
            <LogBlock className="max-h-64 overflow-y-auto">{lastWithOutput.lastRunOutput}</LogBlock>
          </Card>
        ) : null}
      </CardGrid>
      <NewTaskDialog open={creating} onOpenChange={onCreatingChange} />
      {shown ? <TaskDialog key={shown.id} task={shown} onOpenChange={(open) => !open && setOpenId(null)} /> : null}
    </>
  );
}
