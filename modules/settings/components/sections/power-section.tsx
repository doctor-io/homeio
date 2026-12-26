"use client";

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
import { useServerInfo } from "@/modules/system/hooks/useServerInfo";
import { useSystemMetrics } from "@/modules/system/hooks/useSystemMetrics";
import {
  Card,
  CardGrid,
  Field,
  FIELD,
  Hero,
  Notice,
  PRIMARY_BUTTON,
  Row,
  RowButton,
  RowSwitch,
  RowValue,
  SECONDARY_BUTTON,
  Tile,
  Tiles,
  errorText,
} from "@/modules/settings/components/settings-parts";
import {
  DAY_OF_WEEK_OPTIONS,
  SCHEDULE_TIME_OPTIONS,
  capitalize,
  describeSchedule,
  formatUptimeShort,
  type DayOfWeek,
  type SettingsBackend,
} from "@/modules/settings/components/settings-model";
import { cn } from "@/lib/utils";
import { WakeDialog } from "@/modules/settings/components/sections/wake-dialog";
import { requestSessionAction } from "@/lib/desktop/session-events";
import { useState } from "react";

type Confirm = "restart" | "reboot" | "shutdown" | "reset";

const CONFIRMS: Record<Confirm, { title: string; text: string; action: string }> = {
  restart: {
    title: "Restart Homeio?",
    text: "Homeio is back in about 30 seconds. Your apps keep running.",
    action: "Restart",
  },
  reboot: {
    title: "Reboot the server?",
    text: "Every app stops and starts again. The server is offline for about 2 minutes.",
    action: "Reboot",
  },
  shutdown: {
    title: "Shut down the server?",
    text: "It powers off completely. Someone has to switch it on again before Homeio comes back.",
    action: "Shut down",
  },
  reset: {
    title: "Erase Homeio?",
    text: "Every app, image and volume is removed, the database is reset and everything under /DATA is deleted, backups included. Drives and network shares connected there keep their files. The server then restarts, ready to set up again.",
    action: "Erase",
  },
};

/** Typing a word makes erasing everything a deliberate act. */
const RESET_WORD = "erase";

function ScheduleDialog({ backend, onOpenChange }: { backend: SettingsBackend; onOpenChange: (open: boolean) => void }) {
  const saved = backend.power.scheduledReboot;
  const [frequency, setFrequency] = useState(saved.frequency);
  const [dayOfWeek, setDayOfWeek] = useState<DayOfWeek>(saved.dayOfWeek);
  const [time, setTime] = useState(saved.time);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await backend.actions.saveScheduledReboot({ enabled: true, frequency, dayOfWeek, time });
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
          <DialogTitle>Reboot on a schedule</DialogTitle>
          <DialogDescription>On the server’s clock. Apps come back by themselves.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <Field label="How often">
            <select className={FIELD} value={frequency} onChange={(event) => setFrequency(event.target.value as "daily" | "weekly")}>
              <option value="daily">Every night</option>
              <option value="weekly">Once a week</option>
            </select>
          </Field>
          <Field label="At">
            <select className={FIELD} value={time} onChange={(event) => setTime(event.target.value)}>
              {SCHEDULE_TIME_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </Field>
          {frequency === "weekly" ? (
            <Field label="On">
              <select className={FIELD} value={dayOfWeek} onChange={(event) => setDayOfWeek(event.target.value as DayOfWeek)}>
                {DAY_OF_WEEK_OPTIONS.map((day) => (
                  <option key={day} value={day}>
                    {capitalize(day)}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
        </div>
        {error ? <Notice tone="bad">{error}</Notice> : null}
        <DialogFooter>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
            Cancel
          </button>
          <button type="button" className={PRIMARY_BUTTON} disabled={saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Turn on"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PowerSection({ backend, isDemoMode }: { backend: SettingsBackend; isDemoMode: boolean }) {
  const power = backend.power;
  const { data: metrics } = useSystemMetrics();
  const { data: info } = useServerInfo();
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [typed, setTyped] = useState("");
  const [scheduling, setScheduling] = useState(false);
  const [waking, setWaking] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const uptime = formatUptimeShort(metrics?.uptimeSeconds);
  const bootedAt = metrics ? new Date(Date.now() - metrics.uptimeSeconds * 1000) : null;
  const schedule = power.scheduledReboot;
  const pending = power.restart.isPending || power.reboot.isPending || power.shutdown.isPending || power.factoryReset.isPending;
  const error = power.restart.error ?? power.reboot.error ?? power.shutdown.error ?? power.factoryReset.error;

  async function turnScheduleOff() {
    setScheduleError(null);
    try {
      await backend.actions.saveScheduledReboot({ enabled: false, frequency: schedule.frequency, dayOfWeek: schedule.dayOfWeek, time: schedule.time });
    } catch (reason) {
      setScheduleError(errorText(reason, "The schedule couldn’t be changed."));
    }
  }

  function run(kind: Confirm) {
    const action =
      kind === "restart"
        ? backend.actions.restartHomeio
        : kind === "reboot"
          ? backend.actions.rebootNow
          : kind === "shutdown"
            ? backend.actions.shutdownNow
            : backend.actions.factoryReset;
    void action().catch(() => undefined);
  }

  return (
    <>
      {error ? <Notice tone="bad">{error}</Notice> : null}
      <Hero
        label="Power"
        icon="homeio-box"
        iconSize={104}
        title={uptime ? `Running for ${uptime}` : "Running"}
        sub={[
          bootedAt
            ? `Started ${bootedAt.toLocaleDateString(undefined, { weekday: "long" })} at ${bootedAt.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })}`
            : null,
          info ? (info.battery.hasBattery ? "has a battery" : "on mains power") : null,
        ]
          .filter(Boolean)
          .join(" · ")}
        chips={[schedule.enabled ? { text: `Reboots ${describeSchedule(schedule).toLowerCase()}`, tone: "info" } : { text: "No reboot scheduled", tone: "off" }]}
      />
      {!isDemoMode && !power.reboot.available && !power.shutdown.available ? (
        <Notice tone="info">Homeio can’t restart or switch off this machine: that needs Homeio installed directly on a Linux server.</Notice>
      ) : null}
      <CardGrid>
        <Card title="This browser" wide>
          <Row icon="secret-key" label="Lock the screen" hint="Apps keep running. Ctrl or ⌘ L does it too">
            <RowButton onClick={() => requestSessionAction("lock")}>Lock</RowButton>
          </Row>
          <Row icon="users" label="Sign out" hint="Other devices sign out from Account and access › Signed-in devices">
            <RowButton onClick={() => requestSessionAction("sign-out")}>Sign out</RowButton>
          </Row>
        </Card>
        <Card title="Now" wide>
          <Tiles>
            <Tile icon="homeio-box" title="Restart Homeio" sub="Apps keep running" disabled={!power.restart.available || pending || isDemoMode} onClick={() => setConfirm("restart")} />
            <Tile icon="auto-heal" title="Reboot the server" sub="About 2 minutes offline" disabled={!power.reboot.available || pending || isDemoMode} onClick={() => setConfirm("reboot")} />
            <Tile icon="power-off" title="Shut down" sub="Someone must switch it on" disabled={!power.shutdown.available || pending || isDemoMode} onClick={() => setConfirm("shutdown")} />
            <Tile icon="phone" title="Wake on LAN" sub="From the Homeio app" disabled={isDemoMode} onClick={() => setWaking(true)} />
          </Tiles>
        </Card>
        <Card title="Schedule">
          <Row icon="clock" label="Reboot on a schedule" hint={schedule.enabled ? describeSchedule(schedule) : "Off"} disabled={!schedule.available}>
            <RowSwitch
              label="Reboot on a schedule"
              checked={schedule.enabled}
              disabled={!schedule.available || schedule.isPending || isDemoMode}
              onChange={(on) => (on ? setScheduling(true) : void turnScheduleOff())}
            />
          </Row>
          <Row icon="battery" label="Power supply" hint="What the server runs on">
            <RowValue>{info ? (info.battery.hasBattery ? "Battery" : "Mains") : "—"}</RowValue>
          </Row>
          {scheduleError ?? schedule.error ? <p role="alert" className="pb-2 text-[13px] font-semibold text-danger-ink">{scheduleError ?? schedule.error}</p> : null}
        </Card>
        <Card title="Start over">
          <Row icon="power-off" label="Erase Homeio" hint="Apps, users, settings and everything in /DATA.">
            <RowButton tone="danger" disabled={!power.factoryReset.available || pending || isDemoMode} onClick={() => setConfirm("reset")}>
              Reset
            </RowButton>
          </Row>
        </Card>
      </CardGrid>
      {waking ? <WakeDialog onOpenChange={setWaking} /> : null}
      {scheduling ? <ScheduleDialog backend={backend} onOpenChange={setScheduling} /> : null}
      <AlertDialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) {
            setConfirm(null);
            setTyped("");
          }
        }}
      >
        {confirm ? (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{CONFIRMS[confirm].title}</AlertDialogTitle>
              <AlertDialogDescription>{CONFIRMS[confirm].text}</AlertDialogDescription>
            </AlertDialogHeader>
            {confirm === "reset" ? (
              <Field label={`Type “${RESET_WORD}” to confirm`}>
                <input autoFocus className={FIELD} value={typed} onChange={(event) => setTyped(event.target.value)} />
              </Field>
            ) : null}
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                className={cn(confirm !== "reboot" && confirm !== "restart" && "bg-danger-fill text-white hover:brightness-110")}
                disabled={confirm === "reset" && typed.trim().toLowerCase() !== RESET_WORD}
                onClick={() => run(confirm)}
              >
                {CONFIRMS[confirm].action}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>
    </>
  );
}
