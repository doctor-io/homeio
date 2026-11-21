"use client";

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import type { PushConfigPublic } from "@/lib/shared/contracts/push";
import { generateNtfyTopic, isGuessableTopic, validateNtfyTopic } from "@/lib/shared/push";
import { queryKeys } from "@/lib/shared/query-keys";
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
  RowBar,
  RowButton,
  RowSwitch,
  SECONDARY_BUTTON,
  errorText,
} from "@/modules/settings/components/settings-parts";
import { isThresholdValid } from "@/modules/settings/components/settings-model";
import type { DesktopPreferencesApi } from "@/modules/settings/components/settings-model";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { EmailDialog, useEmail, useSaveEmail } from "@/modules/settings/components/sections/email-dialog";
import { QuietHoursDialog, describeQuiet, useQuietHours } from "@/modules/settings/components/sections/quiet-hours-dialog";

const DEFAULT_NTFY_URL = "https://ntfy.sh";

async function fetchPush(): Promise<PushConfigPublic> {
  const response = await fetch("/api/v1/settings/push", { cache: "no-store" });
  const json = (await response.json().catch(() => ({}))) as { data?: PushConfigPublic; error?: string };
  if (!response.ok || !json.data) throw new Error(json.error ?? "The push settings couldn’t be read.");
  return json.data;
}

async function savePush(body: Record<string, unknown>): Promise<PushConfigPublic> {
  const response = await fetch("/api/v1/settings/push", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as { data?: PushConfigPublic; error?: string };
  if (!response.ok || !json.data) throw new Error(json.error ?? "Couldn’t save");
  return json.data;
}

async function sendTest() {
  const response = await fetch("/api/v1/settings/push/test", { method: "POST" });
  const json = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) throw new Error(json.error ?? "Couldn’t reach the push server");
}

function usePush() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: queryKeys.pushSettings, queryFn: fetchPush });
  const save = useMutation({
    mutationFn: savePush,
    onSuccess: (data) => queryClient.setQueryData(queryKeys.pushSettings, data),
  });
  return { query, save };
}

function PushDialog({ saved, onOpenChange }: { saved: PushConfigPublic; onOpenChange: (open: boolean) => void }) {
  const { save } = usePush();
  const [enabled, setEnabled] = useState(saved.enabled);
  const [includeContent, setIncludeContent] = useState(saved.includeContent);
  const [topic, setTopic] = useState(saved.ntfyTopic ?? "");
  const [server, setServer] = useState(saved.ntfyUrl || DEFAULT_NTFY_URL);
  // Null while untouched, so an empty box doesn't clear a stored token.
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const topicError = topic ? validateNtfyTopic(topic) : enabled ? "Enter a topic" : null;

  async function submit() {
    if (topicError) {
      setError(topicError);
      return;
    }
    setError(null);
    try {
      await save.mutateAsync({
        enabled,
        includeContent,
        ntfyUrl: server,
        ntfyTopic: topic || null,
        ...(token === null ? {} : { ntfyToken: token }),
      });
      onOpenChange(false);
    } catch (reason) {
      setError(errorText(reason, "Couldn’t save"));
    }
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>Push to your phone</DialogTitle>
          <DialogDescription>Alerts go out through ntfy, and the Homeio app listens on your topic, even when it’s closed.</DialogDescription>
        </DialogHeader>
        <label className="flex items-center justify-between gap-3 text-[15px] font-bold">
          Send alerts to my phone
          <Switch checked={enabled} onCheckedChange={setEnabled} aria-label="Send alerts to my phone" />
        </label>
        <label className="flex items-start justify-between gap-3">
          <span className="flex flex-col gap-0.5">
            <span className="text-[15px] font-bold">Put the alert text in the push</span>
            <span className="text-[12.5px] font-medium text-fg-2">
              {includeContent ? "The push server sees your alert titles and messages." : "Only a signal leaves; the phone reads the alert from Homeio."}
            </span>
          </span>
          <Switch checked={includeContent} onCheckedChange={setIncludeContent} aria-label="Put the alert text in the push" />
        </label>
        <Field
          label="Topic"
          hint={isGuessableTopic(topic) && topic ? "Short topics can be guessed, and on a public server that’s the only lock. Generate one." : "Anyone who knows it can read what the push carries."}
        >
          <span className="flex gap-2">
            <input className={FIELD} value={topic} placeholder="homeio-…" onChange={(event) => setTopic(event.target.value.trim())} />
            <button type="button" className={SECONDARY_BUTTON} onClick={() => setTopic(generateNtfyTopic())}>
              Generate
            </button>
          </span>
        </Field>
        <Field label="Server" hint="ntfy.sh, or your own instance">
          <input className={FIELD} value={server} placeholder={DEFAULT_NTFY_URL} onChange={(event) => setServer(event.target.value)} />
        </Field>
        <Field label="Access token" hint={saved.hasToken && token === null ? "A token is saved." : "Only for protected topics"}>
          <input
            className={FIELD}
            type="password"
            value={token ?? ""}
            placeholder={saved.hasToken ? "•••••••• saved" : ""}
            onChange={(event) => setToken(event.target.value)}
          />
        </Field>
        {saved.hasToken && token === null ? (
          <button type="button" className="self-start text-[13px] font-bold text-link hover:underline" onClick={() => setToken("")}>
            Remove the saved token
          </button>
        ) : null}
        {error ? <Notice tone="bad">{error}</Notice> : null}
        <DialogFooter>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
            Cancel
          </button>
          <button type="button" className={PRIMARY_BUTTON} disabled={save.isPending} onClick={() => void submit()}>
            {save.isPending ? "Saving…" : "Save"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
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
  const { query } = usePush();
  const push = query.data ?? null;
  const [dialog, setDialog] = useState<"push" | "thresholds" | "quiet" | "email" | null>(null);
  const email = useEmail().data ?? null;
  const saveEmail = useSaveEmail();
  const emailOn = Boolean(email?.host && email.alerts);
  const quiet = useQuietHours().data ?? null;
  const [test, setTest] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const prefs = preferences.notificationPreferences;
  const on = Boolean(push?.enabled && push.ntfyTopic);
  const host = push?.ntfyUrl ? push.ntfyUrl.replace(/^https?:\/\//, "") : "ntfy.sh";

  const toggles = [
    { key: "systemAlertsEnabled", label: "The server runs hot or fills up", icon: "metric-temperature" },
    { key: "updateNotificationsEnabled", label: "An update is ready", icon: "update" },
    { key: "backupReportsEnabled", label: "A backup finishes or fails", icon: "backup" },
    { key: "securityEventsEnabled", label: "Someone fails to sign in", icon: "secret-key" },
  ] as const;

  async function runTest() {
    setTest(null);
    try {
      await sendTest();
      setTest({ tone: "ok", text: "Sent. Check the phone." });
    } catch (reason) {
      setTest({ tone: "bad", text: errorText(reason) });
    }
  }

  return (
    <>
      <Hero
        label="Notifications"
        icon="do-not-disturb"
        title={on ? "Alerts reach your phone" : "Alerts stay on this screen"}
        sub={
          on
            ? push?.includeContent
              ? `Sent through ${host}, with the alert text.`
              : `Sent through ${host}. Only a signal leaves the server, never the text.`
            : "Set up push to get them on your phone, even with the app closed."
        }
        chips={[
          on ? { text: "Push on", tone: "ok" } : { text: "Push off", tone: "off" },
          ...(quiet?.enabled ? [{ text: `Quiet ${quiet.from} to ${quiet.to}`, tone: "info" as const }] : []),
        ]}
      />
      <CardGrid>
        <Card title="Where alerts go" wide>
          <Gallery cols={3}>
            <GalleryItem
              icon="phone"
              title="Homeio app"
              sub="Push to your phone"
              chip={on ? "On" : "Off"}
              tone={on ? "ok" : "off"}
              action={on ? { label: "Test", onClick: () => void runTest(), disabled: isDemoMode } : { label: "Set up", onClick: () => setDialog("push"), disabled: isDemoMode || !push }}
            />
            <GalleryItem
              icon="ntfy"
              title="ntfy"
              sub={push?.ntfyTopic ? `${host} · your topic` : "Your own topic"}
              chip={push?.ntfyTopic ? "Set up" : "Not set up"}
              tone={push?.ntfyTopic ? "ok" : "off"}
              action={{ label: push?.ntfyTopic ? "Settings" : "Set up", onClick: () => setDialog("push"), disabled: isDemoMode || !push }}
            />
            <GalleryItem
              icon="mail"
              title="Email"
              sub={email?.host ? email.from.replace(/^.*<|>$/g, "") : "Set up an email account first"}
              chip={emailOn ? "On" : email?.host ? "Off" : "Not set up"}
              tone={emailOn ? "ok" : "off"}
              action={
                email?.host
                  ? { label: email.alerts ? "Turn off" : "Turn on", onClick: () => saveEmail.mutate({ ...email, alerts: !email.alerts }), disabled: isDemoMode || saveEmail.isPending }
                  : { label: "Set up", onClick: () => setDialog("email"), disabled: isDemoMode || !email }
              }
            />
          </Gallery>
          {test ? (
            <p role={test.tone === "bad" ? "alert" : undefined} className={test.tone === "ok" ? "pb-2 text-[13px] font-semibold text-ok-ink" : "pb-2 text-[13px] font-semibold text-danger-ink"}>
              {test.text}
            </p>
          ) : null}
          {query.error ? <p className="pb-2 text-[13px] font-semibold text-danger-ink">{errorText(query.error)}</p> : null}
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
      {dialog === "push" && push ? <PushDialog saved={push} onOpenChange={(open) => !open && setDialog(null)} /> : null}
      {dialog === "email" && email ? <EmailDialog saved={email} onOpenChange={(open) => !open && setDialog(null)} /> : null}
      {dialog === "quiet" && quiet ? <QuietHoursDialog saved={quiet} onOpenChange={(open) => !open && setDialog(null)} /> : null}
      {dialog === "thresholds" ? <ThresholdsDialog preferences={preferences} onOpenChange={(open) => !open && setDialog(null)} /> : null}
    </>
  );
}
