"use client";

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  Card,
  CardGrid,
  Field,
  FIELD,
  Hero,
  Notice,
  PRIMARY_BUTTON,
  Row,
  RowBar,
  RowButton,
  RowSwitch,
  SECONDARY_BUTTON,
} from "@/modules/settings/components/settings-parts";
import { isThresholdValid } from "@/modules/settings/components/settings-model";
import type { DesktopPreferencesApi } from "@/modules/settings/components/settings-model";
import { useState } from "react";
import { EmailDialog, useEmail, useSaveEmail } from "@/modules/settings/components/sections/email-dialog";
import { QuietHoursDialog, describeQuiet, useQuietHours } from "@/modules/settings/components/sections/quiet-hours-dialog";
import { ACCOUNT_PAGE } from "@/modules/settings/components/sections/remote-access-dialog";
import { useRemoteAccess } from "@/modules/settings/hooks/useRemoteAccess";
import { apiJson } from "@/modules/settings/components/sections/settings-api";
import { errorText } from "@/modules/settings/components/settings-parts";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { PushStatus } from "@/lib/shared/contracts/notifications";

const PUSH_URL = "/api/v1/notifications/push";
const usePush = () => useQuery({ queryKey: ["notifications", "push"], queryFn: () => apiJson<PushStatus>(PUSH_URL) });

/** Board CSettings_push / CSettings_pushNone: phones that get Premium push, or the way to get it. */
function PushRows({ isDemoMode }: { isDemoMode: boolean }) {
  const status = usePush().data;
  const price = useRemoteAccess().data?.price;
  const [note, setNote] = useState<Record<string, string>>({});
  const test = useMutation({
    mutationFn: (id: string) => apiJson(`${PUSH_URL}/test`, { method: "POST", body: { id } }),
    onSuccess: (_data, id) => setNote((n) => ({ ...n, [id]: "Test sent. Look at the phone." })),
    onError: (reason, id) => setNote((n) => ({ ...n, [id]: errorText(reason) })),
  });
  if (!status) return null;
  const premium = status.plan === "trial" || status.plan === "active";
  if (!premium && status.devices.length === 0) {
    return (
      <Row icon="phone" label="Phones" hint={`Push to the Homeio app, even when it is closed${price ? ` · ${price}` : ""}`}>
        <RowButton tone="primary" href={ACCOUNT_PAGE}>Get Premium</RowButton>
      </Row>
    );
  }
  const time = (iso: string | null) => (iso ? ` · last alert ${new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "");
  return status.devices.map((d) => (
    <Row key={d.id} icon="phone" label={d.name} hint={note[d.id] ?? (premium ? `Homeio app · push through homeio.me${time(d.lastPushAt)}` : "Paused: Homeio Premium ended")}>
      {premium ? (
        <RowButton disabled={isDemoMode || test.isPending} onClick={() => test.mutate(d.id)}>Send a test</RowButton>
      ) : (
        <RowButton tone="primary" href={ACCOUNT_PAGE}>Get Premium</RowButton>
      )}
    </Row>
  ));
}


type Thresholds = { cpu: string; memory: string; disk: string; temperature: string };

function ThresholdsDialog({ preferences, onOpenChange }: { preferences: DesktopPreferencesApi; onOpenChange: (open: boolean) => void }) {
  const prefs = preferences.notificationPreferences;
  const [draft, setDraft] = useState<Thresholds>({
    cpu: String(prefs.cpuAlertThresholdPercent),
    memory: String(prefs.memoryAlertThresholdPercent),
    disk: String(prefs.diskAlertThresholdPercent),
    temperature: String(prefs.temperatureAlertThresholdCelsius),
  });
  const parsed = {
    cpu: Number.parseInt(draft.cpu, 10),
    memory: Number.parseInt(draft.memory, 10),
    disk: Number.parseInt(draft.disk, 10),
    temperature: Number.parseInt(draft.temperature, 10),
  };
  const valid = isThresholdValid(parsed.cpu) && isThresholdValid(parsed.memory) && isThresholdValid(parsed.disk) && isThresholdValid(parsed.temperature, 150);
  const field = (key: keyof Thresholds, label: string, unit: string) => (
    <Field label={`${label} (${unit})`}>
      <input className={FIELD} type="number" min={1} max={key === "temperature" ? 150 : 100} value={draft[key]} onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} />
    </Field>
  );

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Warn me above</DialogTitle>
          <DialogDescription>An alert fires when the server stays over one of these.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          {field("cpu", "CPU", "%")}
          {field("memory", "Memory", "%")}
          {field("disk", "Disk", "%")}
          {field("temperature", "Temperature", "°C")}
        </div>
        {!valid ? <Notice>Percentages go from 1 to 100, the temperature from 1 to 150 °C.</Notice> : null}
        <DialogFooter>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
            Cancel
          </button>
          <button
            type="button"
            className={PRIMARY_BUTTON}
            disabled={!valid}
            onClick={() => {
              preferences.setNotificationPreferences((current) => ({
                ...current,
                cpuAlertThresholdPercent: parsed.cpu,
                memoryAlertThresholdPercent: parsed.memory,
                diskAlertThresholdPercent: parsed.disk,
                temperatureAlertThresholdCelsius: parsed.temperature,
              }));
              onOpenChange(false);
            }}
          >
            Save
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function NotificationsSection({ preferences, isDemoMode }: { preferences: DesktopPreferencesApi; isDemoMode: boolean }) {
  const [dialog, setDialog] = useState<"thresholds" | "quiet" | "email" | null>(null);
  const email = useEmail().data ?? null;
  const saveEmail = useSaveEmail();
  const emailOn = Boolean(email?.host && email.alerts);
  const address = email?.host ? email.from.replace(/^.*<|>$/g, "") : null;
  const quiet = useQuietHours().data ?? null;
  const prefs = preferences.notificationPreferences;
  const phones = usePush().data?.devices ?? [];
  const pushOn = phones.length > 0;

  const toggles = [
    { key: "systemAlertsEnabled", label: "The server runs hot or fills up", icon: "metric-temperature" },
    { key: "updateNotificationsEnabled", label: "An update is ready", icon: "update" },
    { key: "backupReportsEnabled", label: "A backup finishes or fails", icon: "backup" },
    { key: "securityEventsEnabled", label: "Someone fails to sign in", icon: "secret-key" },
  ] as const;

  return (
    <>
      <Hero
        label="Notifications"
        icon="do-not-disturb"
        title={emailOn ? "Alerts reach your inbox" : "Alerts stay on this screen"}
        sub={
          emailOn && pushOn
            ? `Sent by email to ${address} and to ${phones.map((p) => p.name).join(", ")}, and listed here.`
            : emailOn
              ? `Sent by email to ${address}, and listed here.`
              : "Turn on email to get them anywhere."
        }
        chips={[
          emailOn ? { text: "Email on", tone: "ok" } : { text: "Email off", tone: "off" },
          ...(pushOn ? [{ text: `Push to ${phones.length} phone${phones.length > 1 ? "s" : ""}`, tone: "ok" as const }] : []),
          ...(quiet?.enabled ? [{ text: `Quiet ${quiet.from} to ${quiet.to}`, tone: "info" as const }] : []),
        ]}
      />
      <CardGrid>
        <Card title="Where alerts go" wide>
          <Row icon="mail" label="Email" hint={address ?? "Set up an email account first"}>
            {email?.host ? (
              <RowButton disabled={isDemoMode || saveEmail.isPending} onClick={() => saveEmail.mutate({ ...email, alerts: !email.alerts })}>
                {email.alerts ? "Turn off" : "Turn on"}
              </RowButton>
            ) : (
              <RowButton disabled={isDemoMode || !email} onClick={() => setDialog("email")}>
                Set up
              </RowButton>
            )}
          </Row>
          <PushRows isDemoMode={isDemoMode} />
        </Card>
        <Card title="Tell me when">
          {toggles.map((toggle) => (
            <Row key={toggle.key} icon={toggle.icon} label={toggle.label}>
              <RowSwitch
                label={toggle.label}
                checked={prefs[toggle.key]}
                onChange={(value) => preferences.setNotificationPreferences((current) => ({ ...current, [toggle.key]: value }))}
              />
            </Row>
          ))}
          {/* Not on the board, which only shows the hero chip: the way in to quiet hours. */}
          <Row icon="clock" label="Quiet hours" hint={quiet?.enabled ? describeQuiet(quiet) : "Off"}>
            <RowButton disabled={!quiet || isDemoMode} onClick={() => setDialog("quiet")}>
              {quiet?.enabled ? "Change" : "Set up"}
            </RowButton>
          </Row>
        </Card>
        <Card title="Warn me above" cta={{ label: "Change", onClick: () => setDialog("thresholds") }}>
          <Row label="CPU">
            <RowBar value={`${prefs.cpuAlertThresholdPercent}%`} percent={prefs.cpuAlertThresholdPercent} color="#1A66E0" />
          </Row>
          <Row label="Memory">
            <RowBar value={`${prefs.memoryAlertThresholdPercent}%`} percent={prefs.memoryAlertThresholdPercent} color="#8B5CF6" />
          </Row>
          <Row label="Disk">
            <RowBar value={`${prefs.diskAlertThresholdPercent}%`} percent={prefs.diskAlertThresholdPercent} color="#EA7A0B" />
          </Row>
          <Row label="Temperature">
            <RowBar value={`${prefs.temperatureAlertThresholdCelsius} °C`} percent={prefs.temperatureAlertThresholdCelsius} color="#E5484D" />
          </Row>
        </Card>
      </CardGrid>
      {dialog === "email" && email ? <EmailDialog saved={email} onOpenChange={(open) => !open && setDialog(null)} /> : null}
      {dialog === "quiet" && quiet ? <QuietHoursDialog saved={quiet} onOpenChange={(open) => !open && setDialog(null)} /> : null}
      {dialog === "thresholds" ? <ThresholdsDialog preferences={preferences} onOpenChange={(open) => !open && setDialog(null)} /> : null}
    </>
  );
}
