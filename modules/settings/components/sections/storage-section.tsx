"use client";

import type { HomeioIconName } from "@/components/icons/icon-assets";
import type { DiskMonitorEntry } from "@/lib/shared/contracts/disks";
import { useUsbDrives } from "@/modules/files/hooks/useUsbDrives";
import { diskRole, diskSize, diskUsage } from "@/modules/system/components/monitor/monitor-disks";
import { useDiskMonitor } from "@/modules/system/hooks/useDiskMonitor";
import { useSystemMetrics } from "@/modules/system/hooks/useSystemMetrics";
import {
  Card,
  CardGrid,
  Chip,
  Gallery,
  GalleryItem,
  Hero,
  Notice,
  PRIMARY_BUTTON,
  Row,
  RowButton,
  RowValue,
  type HeroChip,
  type Tone,
} from "@/modules/settings/components/settings-parts";
import { formatSize, type SettingsBackend } from "@/modules/settings/components/settings-model";
import { StorageSpaceAnalyzer } from "@/modules/settings/components/sections/storage-space-analyzer";

const BAR_COLORS = ["#1A66E0", "#8B5CF6", "#F59E0B", "#16A34A"];

function isUsb(disk: DiskMonitorEntry) {
  return disk.isRemovable || disk.mediaType === "removable" || disk.transport === "usb";
}

function icon(disk: DiskMonitorEntry): HomeioIconName {
  if (isUsb(disk)) return "usb-drive";
  return disk.mediaType === "hdd" ? "hdd" : "disk-nvme";
}

function health(disk: DiskMonitorEntry): { chip: string; tone: Tone } {
  if (isUsb(disk)) return { chip: "Removable", tone: "warn" };
  if (disk.health === "healthy") return { chip: "Healthy", tone: "ok" };
  if (disk.health === "degraded") return { chip: "Failing", tone: "bad" };
  return { chip: "No SMART data", tone: "off" };
}

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

export function StorageSection({
  backend,
  onOpenFiles,
}: {
  backend: SettingsBackend;
  onOpenFiles?: () => void;
}) {
  const monitor = useDiskMonitor(true);
  const { data: metrics } = useSystemMetrics();
  const usb = useUsbDrives();
  const storage = backend.storage;

  const disks = monitor.data?.disks ?? [];
  const internal = disks.filter((disk) => !isUsb(disk));
  const removable = disks.filter(isUsb);
  const volumes = metrics?.storage?.volumes;
  const totalBytes = internal.reduce((sum, disk) => sum + (disk.sizeBytes ?? 0), 0) || storage.totalBytes;
  const failing = internal.filter((disk) => disk.health === "degraded").length;
  const unknown = internal.filter((disk) => disk.health !== "healthy" && disk.health !== "degraded").length;
  const localShares = storage.shares.filter((share) => share.protocol !== "SMB/CIFS");
  const networkShares = storage.shares.filter((share) => share.protocol === "SMB/CIFS");

  const diskChip: HeroChip =
    internal.length === 0
      ? { text: "No disks found", tone: "off" }
      : failing
        ? { text: `${plural(failing, "disk is", "disks are")} failing`, tone: "bad" }
        : unknown === internal.length
          ? { text: "No disk health data", tone: "off" }
          : { text: "All disks healthy", tone: "ok" };

  const parts = [
    internal.length ? `${plural(internal.length, "disk", "disks")} inside` : null,
    removable.length ? plural(removable.length, "USB drive", "USB drives") : null,
    networkShares.length ? plural(networkShares.length, "NAS share", "NAS shares") : null,
  ].filter(Boolean) as string[];
  const sub = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "No disks found yet");

  return (
    <>
      {storage.warning ? <Notice>{storage.warning}</Notice> : null}
      {monitor.data?.unavailableReason ? <Notice tone="info">{monitor.data.unavailableReason}</Notice> : null}
      <Hero
        label="Storage"
        icon="storage"
        title={totalBytes ? `${formatSize(totalBytes)} of storage` : "Storage"}
        sub={sub}
        chips={[diskChip, { text: `Files live in ${storage.mountPath}`, tone: "info" }]}
        stats={[
          { label: "Used", value: formatSize(storage.usedBytes) },
          { label: "Free", value: formatSize(storage.availableBytes) },
          { label: "Disks", value: String(disks.length || "—") },
          { label: "Shared folders", value: String(localShares.length) },
        ]}
      />
      <CardGrid>
        <Card title="Disks" wide>
          {monitor.isLoading ? (
            <Row icon="storage" label="Finding the disks…" />
          ) : disks.length === 0 ? (
            <Row icon="storage" label="No disks found" hint={monitor.error instanceof Error ? monitor.error.message : undefined} />
          ) : (
            <Gallery cols={3}>
              {disks.map((disk, index) => {
                const used = diskUsage(disk, volumes);
                const state = health(disk);
                const drive = usb.drives.find((entry) => entry.device === disk.device || entry.device.endsWith(`/${disk.name}`));
                const role = diskRole(disk);
                const model = [disk.vendor, disk.model].filter(Boolean).join(" ");
                const fs = disk.partitions.find((partition) => partition.fstype)?.fstype;
                return (
                  <GalleryItem
                    key={disk.name}
                    icon={icon(disk)}
                    title={isUsb(disk) ? model || disk.name : role && role !== "USB" ? `${disk.name} · ${role}` : disk.name}
                    sub={[isUsb(disk) ? "USB" : model || null, diskSize(disk.sizeBytes), isUsb(disk) ? fs : null].filter(Boolean).join(" · ")}
                    chip={state.chip}
                    tone={state.tone}
                    bar={used ? { percent: used.percent, color: BAR_COLORS[index % BAR_COLORS.length] } : undefined}
                    action={drive ? { label: usb.isEjecting ? "Ejecting…" : "Eject", onClick: () => usb.eject(drive.id), disabled: usb.isEjecting } : undefined}
                  />
                );
              })}
            </Gallery>
          )}
        </Card>
        <StorageSpaceAnalyzer demoMode={backend.general?.isDemoMode} />
        <Card title="Shared folders">
          {localShares.map((share) => (
            <Row key={share.id} icon="shared-folder" label={share.name} hint={share.source}>
              <Chip tone={share.status === "Mounted" ? "ok" : share.status === "Unmounted" ? "off" : "warn"}>
                {share.status === "Mounted" ? "SMB" : share.status}
              </Chip>
            </Row>
          ))}
          <Row icon="folder-data" label="Share a folder" hint="Seen by other computers on the network">
            {onOpenFiles ? (
              <RowButton tone="primary" onClick={onOpenFiles}>
                Add
              </RowButton>
            ) : null}
          </Row>
        </Card>
        <Card title="Network shares">
          {networkShares.length > 0 ? (
            networkShares.map((share) => (
              <Row key={share.id} icon="nas" label="Network share" hint={`${share.source} · ${share.status.toLowerCase()}`}>
                <RowValue>{share.name}</RowValue>
              </Row>
            ))
          ) : (
            <Row icon="nas" label="No network share yet" hint="Folders from a NAS or another computer">
              {onOpenFiles ? <RowButton onClick={onOpenFiles}>Connect in Files</RowButton> : null}
            </Row>
          )}
        </Card>
      </CardGrid>
    </>
  );
}

/** The section's action in the title row. */
export function StorageAction({ onOpenDiskManager }: { onOpenDiskManager?: () => void }) {
  if (!onOpenDiskManager) return null;
  return (
    <button type="button" className={PRIMARY_BUTTON} onClick={onOpenDiskManager}>
      Manage disks
    </button>
  );
}
