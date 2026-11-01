"use client";

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import type { SystemSecurityPolicy, SystemSecuritySettings } from "@/lib/shared/contracts/system";
import {
  Card,
  CardGrid,
  Chip,
  Field,
  FIELD,
  Gallery,
  GalleryItem,
  Hero,
  Notice,
  PRIMARY_BUTTON,
  Row,
  SECONDARY_BUTTON,
  errorText,
} from "@/modules/settings/components/settings-parts";
import {
  capitalize,
  formatDuration,
  isBanDurationValid,
  isMaxRetriesValid,
  type SettingsBackend,
} from "@/modules/settings/components/settings-model";
import type { SignInEvent } from "@/lib/shared/contracts/auth";
import { deviceName, isHomeioApp, networkOf, seenLabel } from "@/modules/settings/components/sections/users-section";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

type Editing = "firewall" | "fail2ban";

function current(security: SettingsBackend["security"]): SystemSecuritySettings {
  return {
    firewallEnabled: security.firewall.enabled,
    firewallIncomingPolicy: security.firewall.incomingPolicy,
    firewallOutgoingPolicy: security.firewall.outgoingPolicy,
    fail2banEnabled: security.fail2ban.enabled,
    fail2banMaxRetries: security.fail2ban.maxRetries,
    fail2banBanDurationSeconds: security.fail2ban.banDuration,
  };
}

function SecurityDialog({ editing, backend, onOpenChange }: { editing: Editing; backend: SettingsBackend; onOpenChange: (open: boolean) => void }) {
  const security = backend.security;
  const [draft, setDraft] = useState(() => current(security));
  const [retries, setRetries] = useState(String(security.fail2ban.maxRetries));
  const [minutes, setMinutes] = useState(String(Math.round(security.fail2ban.banDuration / 60)));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const maxRetries = Number.parseInt(retries, 10);
  const banSeconds = Number.parseInt(minutes, 10) * 60;
  const valid = editing === "firewall" || (isMaxRetriesValid(maxRetries) && isBanDurationValid(banSeconds));
  const policies = security.firewall.policyOptions;

  async function save() {
    if (!valid) return;
    setSaving(true);
    setError(null);
    try {
      await backend.actions.saveSecuritySettings(
        editing === "firewall" ? draft : { ...draft, fail2banMaxRetries: maxRetries, fail2banBanDurationSeconds: banSeconds },
      );
      onOpenChange(false);
    } catch (reason) {
      setError(errorText(reason, "The settings couldn’t be saved."));
    } finally {
      setSaving(false);
    }
  }

  const policySelect = (value: SystemSecurityPolicy, onChange: (next: SystemSecurityPolicy) => void, disabled: boolean) => (
    <select className={FIELD} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as SystemSecurityPolicy)}>
      {policies.map((policy) => (
        <option key={policy} value={policy}>
          {capitalize(policy)}
        </option>
      ))}
    </select>
  );

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{editing === "firewall" ? "Firewall" : "Intrusion prevention"}</DialogTitle>
          <DialogDescription>
            {editing === "firewall"
              ? "UFW decides what may reach this server from the internet. Your home network, Tailscale and apps always get in."
              : "Fail2ban bans an address that keeps failing to sign in."}
          </DialogDescription>
        </DialogHeader>
        {editing === "firewall" ? (
          <>
            <label className="flex items-center justify-between gap-3 text-[15px] font-bold">
              Firewall on
              <Switch checked={draft.firewallEnabled} onCheckedChange={(firewallEnabled) => setDraft({ ...draft, firewallEnabled })} aria-label="Firewall on" />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Incoming">
                {policySelect(draft.firewallIncomingPolicy, (firewallIncomingPolicy) => setDraft({ ...draft, firewallIncomingPolicy }), !draft.firewallEnabled)}
              </Field>
              <Field label="Outgoing">
                {policySelect(draft.firewallOutgoingPolicy, (firewallOutgoingPolicy) => setDraft({ ...draft, firewallOutgoingPolicy }), !draft.firewallEnabled)}
              </Field>
            </div>
          </>
        ) : (
          <>
            <label className="flex items-center justify-between gap-3 text-[15px] font-bold">
              Intrusion prevention on
              <Switch checked={draft.fail2banEnabled} onCheckedChange={(fail2banEnabled) => setDraft({ ...draft, fail2banEnabled })} aria-label="Intrusion prevention on" />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Ban after" hint={isMaxRetriesValid(maxRetries) ? "failed sign-ins" : `Between ${security.fail2ban.maxRetriesBounds.min} and ${security.fail2ban.maxRetriesBounds.max}.`}>
                <input className={FIELD} type="number" value={retries} disabled={!draft.fail2banEnabled} onChange={(event) => setRetries(event.target.value)} />
              </Field>
              <Field
                label="For"
                hint={
                  isBanDurationValid(banSeconds)
                    ? "minutes"
                    : `Between ${Math.ceil(security.fail2ban.banDurationBounds.min / 60)} and ${Math.floor(security.fail2ban.banDurationBounds.max / 60)} minutes.`
                }
              >
                <input className={FIELD} type="number" value={minutes} disabled={!draft.fail2banEnabled} onChange={(event) => setMinutes(event.target.value)} />
              </Field>
            </div>
          </>
        )}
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

export function SecuritySection({ backend, isDemoMode }: { backend: SettingsBackend; isDemoMode: boolean }) {
  const security = backend.security;
  const [editing, setEditing] = useState<Editing | null>(null);
  const firewall = security.firewall.enabled;
  const fail2ban = security.fail2ban.enabled;
  const on = [firewall, fail2ban, true].filter(Boolean).length;
  const locked = isDemoMode || security.unavailable || security.isLoading;

  return (
    <>
      {isDemoMode ? <Notice tone="info">This is the demo: the firewall and intrusion prevention can’t be changed.</Notice> : null}
      {security.error ? <Notice>{security.error}</Notice> : null}
      <Hero
        label="Security"
        icon="secret-key"
        title={on === 3 ? "Well protected" : "Could be safer"}
        sub={`${on} of 3 protections are on.${on < 3 ? " Turn the others on below." : " A passkey would add one more."}`}
        chips={[
          firewall ? { text: "Firewall on", tone: "ok" } : { text: "Firewall off", tone: "warn" },
          fail2ban ? { text: "Banning repeat failures", tone: "ok" } : { text: "No intrusion prevention", tone: "warn" },
        ]}
        stats={[
          { label: "Ban after", value: `${security.fail2ban.maxRetries} tries` },
          { label: "Ban for", value: formatDuration(security.fail2ban.banDuration) },
          { label: "Incoming", value: capitalize(security.firewall.incomingPolicy) },
          { label: "Outgoing", value: capitalize(security.firewall.outgoingPolicy) },
        ]}
      />
      <CardGrid>
        <Card title="Protections" wide>
          <Gallery cols={4}>
            <GalleryItem
              icon="firewall"
              title="Firewall"
              sub={firewall ? `Incoming ${security.firewall.incomingPolicy === "allow" ? "allowed" : "blocked"} unless a rule says otherwise` : "Everything can reach the server"}
              chip={firewall ? "On" : "Off"}
              tone={firewall ? "ok" : "off"}
              action={{ label: "Rules", onClick: () => setEditing("firewall"), disabled: locked }}
            />
            <GalleryItem
              icon="secret-key"
              title="Intrusion prevention"
              sub={`Ban after ${security.fail2ban.maxRetries} failed sign-ins, ${formatDuration(security.fail2ban.banDuration)}`}
              chip={fail2ban ? "On" : "Off"}
              tone={fail2ban ? "ok" : "off"}
              action={{ label: "Settings", onClick: () => setEditing("fail2ban"), disabled: locked }}
            />
            <GalleryItem icon="backup-code" title="Password before risky actions" sub="Formatting, resets, restores" chip="On" tone="ok" />
            <GalleryItem icon="backup-code" title="Passkey" sub="Sign in without a password" chip="Roadmap" tone="info" />
          </Gallery>
        </Card>
        <Card title="Recent sign-ins" wide>
          <RecentSignIns />
        </Card>
      </CardGrid>
      {editing ? <SecurityDialog key={editing} editing={editing} backend={backend} onOpenChange={(open) => !open && setEditing(null)} /> : null}
    </>
  );
}

const OUTCOME: Record<SignInEvent["outcome"], "ok" | "warn" | "bad"> = { success: "ok", failed: "warn", blocked: "bad" };

function RecentSignIns() {
  const signIns = useQuery({
    queryKey: ["settings", "sign-ins"],
    queryFn: async () => {
      const response = await fetch("/api/v1/auth/sign-ins", { cache: "no-store" });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      return ((await response.json()) as { data: SignInEvent[] }).data;
    },
  });
  const events = signIns.data ?? [];
  if (signIns.isSuccess && events.length === 0) {
    return <Row icon="settings-general" label="No sign-ins yet" hint="Each one appears here, with the attempts that failed" />;
  }
  return (
    <>
      {events.map((event) => (
        <Row
          key={`${event.at}-${event.ip}`}
          icon={isHomeioApp(event.userAgent) ? "phone" : "settings-general"}
          label={event.outcome === "success" ? deviceName(event.userAgent) : `“${event.username}” · ${deviceName(event.userAgent)}`}
          hint={event.ip ? networkOf(event.ip) : "Unknown address"}
        >
          <Chip tone={OUTCOME[event.outcome]}>
            {event.outcome === "blocked" ? "Blocked" : event.outcome === "failed" ? "Wrong password" : seenLabel(event.at).replace("Active", "Now")}
          </Chip>
        </Row>
      ))}
    </>
  );
}
