"use client";

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { WeatherLocation } from "@/lib/desktop/appearance";
import { formatShortTime } from "@/lib/desktop/clock-format";
import { describeWeatherLocation, WeatherLocationDialog } from "@/modules/settings/components/sections/weather-location-dialog";
import { useDiskMonitor } from "@/modules/system/hooks/useDiskMonitor";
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
  formatSize,
  formatUptimeShort,
  isValidHostname,
  normalizeHostnameDraft,
  type DesktopPreferencesApi,
  type SettingsBackend,
  type SettingsSectionId,
} from "@/modules/settings/components/settings-model";
import { useState } from "react";

const REPO = "https://github.com/doctor-io/homeio";

function percent(value: number | undefined | null) {
  return value === undefined || value === null || !Number.isFinite(value) ? "—" : `${Math.round(value)}%`;
}

/** "Intel N100": the brand without the marketing words systeminformation keeps. */
function processorName(brand: string | null | undefined, manufacturer: string | null | undefined) {
  const name = [manufacturer, brand].filter(Boolean).join(" ").replace(/\((R|TM)\)/gi, "").replace(/\s+CPU.*$/i, "");
  return name.replace(/\s+/g, " ").trim() || null;
}

function HostnameDialog({
  current,
  open,
  onOpenChange,
  backend,
}: {
  current: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  backend: SettingsBackend;
}) {
  const [draft, setDraft] = useState(current);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const name = normalizeHostnameDraft(draft);
  const valid = isValidHostname(name);

  async function save() {
    if (!valid) return;
    setSaving(true);
    setError(null);
    try {
      await backend.actions.saveGeneralPreferences({ hostname: name, timezone: backend.generalPreferences.timezone });
      onOpenChange(false);
    } catch (reason) {
      setError(errorText(reason, "The name couldn’t be changed."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Rename this server</DialogTitle>
          <DialogDescription>Other devices find it by this name, and as {name || "name"}.local on the home network.</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3.5"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Field label="Name" hint={valid ? "Letters, digits, dots and dashes." : "Use lowercase letters, digits, dots and dashes, starting with a letter or digit."}>
            <input autoFocus className={FIELD} value={draft} onChange={(event) => setDraft(event.target.value)} aria-invalid={!valid} />
          </Field>
          {error ? <Notice tone="bad">{error}</Notice> : null}
          <DialogFooter>
            <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
              Cancel
            </button>
            <button type="submit" className={PRIMARY_BUTTON} disabled={!valid || saving || name === current}>
              {saving ? "Renaming…" : "Rename"}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function TimezoneDialog({
  open,
  onOpenChange,
  backend,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  backend: SettingsBackend;
}) {
  const prefs = backend.generalPreferences;
  const [draft, setDraft] = useState(prefs.timezone);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const browserZone = typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : null;
  // Every zone the browser knows; the server accepts any IANA zone.
  const known = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  const options = [...new Set([prefs.timezone, ...(browserZone ? [browserZone] : []), ...prefs.timezoneOptions, ...known])];

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await backend.actions.saveGeneralPreferences({ hostname: prefs.hostname, timezone: draft });
      onOpenChange(false);
    } catch (reason) {
      setError(errorText(reason, "The time zone couldn’t be changed."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Time zone</DialogTitle>
          <DialogDescription>Backups, tasks and scheduled reboots run on this clock.</DialogDescription>
        </DialogHeader>
        <Field label="Time zone">
          <select className={FIELD} value={draft} onChange={(event) => setDraft(event.target.value)}>
            {options.map((zone) => (
              <option key={zone} value={zone}>
                {zone}
              </option>
            ))}
          </select>
        </Field>
        {browserZone && browserZone !== draft ? (
          <button type="button" className="self-start text-sm font-bold text-link hover:underline" onClick={() => setDraft(browserZone)}>
            Use this browser’s zone, {browserZone}
          </button>
        ) : null}
        {error ? <Notice tone="bad">{error}</Notice> : null}
        <DialogFooter>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
            Cancel
          </button>
          <button type="button" className={PRIMARY_BUTTON} disabled={saving || draft === prefs.timezone} onClick={() => void save()}>
            {saving ? "Saving…" : "Save"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function GeneralSection({
  backend,
  preferences,
  weatherLocation,
  onWeatherLocationChange,
  onOpenSection,
}: {
  backend: SettingsBackend;
  preferences: DesktopPreferencesApi;
  weatherLocation: WeatherLocation | null;
  onWeatherLocationChange: (value: WeatherLocation | null) => void;
  onOpenSection: (id: SettingsSectionId) => void;
}) {
  const { data: metrics } = useSystemMetrics();
  const { data: info } = useServerInfo();
  const disks = useDiskMonitor(true);
  const [dialog, setDialog] = useState<"name" | "timezone" | "weather" | null>(null);

  const hostname = backend.generalPreferences.hostname || backend.general.hostname;
  // macOS hostnames already end in .local; the mDNS name doesn't repeat it.
  const mdnsName = hostname.endsWith(".local") ? hostname : `${hostname}.local`;
  const updates = backend.updates;
  const version = updates.currentVersion || backend.general.appVersion;
  const upToDate = !updates.updateAvailable;
  const cpu = processorName(info?.cpu.brand, info?.cpu.manufacturer);
  const memoryTotal = info?.memory.totalBytes ?? metrics?.memory.totalBytes ?? null;
  const diskCount = (disks.data?.disks ?? []).filter((disk) => !disk.isRemovable && disk.transport !== "usb").length;
  const uptime = formatUptimeShort(metrics?.uptimeSeconds);
  const temperature = metrics?.temperature.mainCelsius;
  const storage = metrics?.storage;
  const distro = [info?.os.distro, info?.os.release].filter(Boolean).join(" ");
  const kernel = info?.os.kernel?.split("-")[0] ?? null;

  const sub = [
    cpu,
    memoryTotal ? `${formatSize(memoryTotal)} memory` : null,
    diskCount ? `${diskCount} ${diskCount === 1 ? "disk" : "disks"}` : null,
    mdnsName,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      {backend.general.warning ? <Notice>{backend.general.warning}</Notice> : null}
      <Hero
        label="General"
        icon="homeio-box"
        iconSize={104}
        title={hostname}
        onRename={() => setDialog("name")}
        sub={sub}
        chips={[
          upToDate
            ? { text: `Homeio ${version} · up to date`, tone: "ok" }
            : { text: `Homeio ${updates.latestVersion} is ready`, tone: "warn" },
          ...(uptime ? [{ text: `Online for ${uptime}`, tone: "info" as const }] : []),
        ]}
        stats={[
          { label: "CPU", value: percent(metrics?.cpu.normalizedPercent) },
          { label: "Memory", value: percent(metrics?.memory.usedPercent) },
          { label: "Storage", value: storage ? `${formatSize(storage.availableBytes)} free` : "—" },
          { label: "Temperature", value: temperature !== null && temperature !== undefined ? `${Math.round(temperature)} °C` : "—" },
        ]}
      />
      <CardGrid>
        <Card title="This server">
          <Row icon="network" label="Name on the network" hint={mdnsName === hostname ? hostname : `${hostname} · also ${mdnsName}`}>
            <RowButton onClick={() => setDialog("name")}>Rename</RowButton>
          </Row>
          <Row icon="clock" label="Time zone" hint="Backups and tasks follow this clock">
            <button type="button" onClick={() => setDialog("timezone")} className="max-w-[55%] truncate text-right text-sm font-bold hover:text-link">
              {backend.generalPreferences.timezone}
            </button>
          </Row>
          <Row icon="language" label="Language" hint={<>Français and <bdi>العربية</bdi> coming</>}>
            <RowValue>English</RowValue>
          </Row>
        </Card>
        <Card title="Hardware">
          <Row
            icon="metric-cpu"
            label="Processor"
            hint={[info?.cpu.physicalCores ?? info?.cpu.cores ? `${info?.cpu.physicalCores ?? info?.cpu.cores} cores` : null, temperature != null ? `${Math.round(temperature)} °C` : null]
              .filter(Boolean)
              .join(" · ") || undefined}
          >
            <RowValue>{cpu ?? "—"}</RowValue>
          </Row>
          <Row icon="metric-memory" label="Memory" hint={metrics ? `${formatSize(metrics.memory.usedBytes)} in use` : undefined}>
            <RowValue>{formatSize(memoryTotal)}</RowValue>
          </Row>
          <Row icon="advanced" label="System" hint={[info?.os.platform === "linux" ? distro || null : kernel, info?.os.arch ?? metrics?.architecture].filter(Boolean).join(" · ") || undefined}>
            <RowValue>{info?.os.platform === "linux" && kernel ? `Linux ${kernel}` : (distro || metrics?.platform || "—")}</RowValue>
          </Row>
        </Card>
        <Card title="Clock and weather">
          <Row icon="clock" label="24-hour clock" hint={`${formatShortTime(new Date(), preferences.preferences.timeFormat)} on the taskbar, lock screen and widgets`}>
            <RowSwitch
              label="24-hour clock"
              checked={preferences.preferences.timeFormat === "24h"}
              onChange={(on) => preferences.setTimeFormat(on ? "24h" : "12h")}
            />
          </Row>
          <Row
            icon="cloud-on-demand"
            label="Weather location"
            hint={weatherLocation ? `${describeWeatherLocation(weatherLocation)} · the same for every browser` : "Not set · each browser asks for its own"}
          >
            <RowButton onClick={() => setDialog("weather")}>{weatherLocation ? "Change" : "Set"}</RowButton>
          </Row>
        </Card>
        <Card title="Homeio" wide>
          <Tiles>
            <Tile
              icon="update"
              title="Updates"
              sub={upToDate ? `${version} · up to date` : `${updates.latestVersion} is ready`}
              onClick={() => onOpenSection("updates")}
            />
            <Tile icon="category-developer" title="Source code" sub="GitHub · AGPL-3.0" href={REPO} />
            <Tile icon="heart" title="Support Homeio" sub="Sponsor the project" href="https://github.com/sponsors/doctor-io" />
            <Tile icon="bug" title="Report a problem" sub="Opens an issue on GitHub" href={`${REPO}/issues/new`} />
          </Tiles>
        </Card>
      </CardGrid>
      {dialog === "name" ? (
        <HostnameDialog current={hostname} open onOpenChange={(open) => !open && setDialog(null)} backend={backend} />
      ) : null}
      {dialog === "weather" ? (
        <WeatherLocationDialog value={weatherLocation} open onOpenChange={(open) => !open && setDialog(null)} onSave={onWeatherLocationChange} />
      ) : null}
      {dialog === "timezone" ? <TimezoneDialog open onOpenChange={(open) => !open && setDialog(null)} backend={backend} /> : null}
    </>
  );
}
