"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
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
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import type { DiskDevice, DiskFilesystem, DiskMonitorEntry, DiskPartition } from "@/lib/shared/contracts/disks";
import type { StorageVolumeMetrics } from "@/lib/shared/contracts/system";
import { cn } from "@/lib/utils";
import { isElevationCancelled } from "@/modules/auth/elevation/elevation-error";
import { useDiskMonitor } from "@/modules/system/hooks/useDiskMonitor";
import {
  useDiskCreatePartition,
  useDiskFormat,
  useDiskMount,
  useDiskUnmount,
  useDiskWipe,
  useDisks,
} from "@/modules/system/hooks/useDisks";
import { useSystemMetrics } from "@/modules/system/hooks/useSystemMetrics";
import { useState } from "react";
import { toast } from "sonner";

// "Disks and partitions" and "Format a partition" from the system tools boards.

const MIB = 1024 * 1024;

export function formatDiskSize(bytes: number | null | undefined) {
  if (!bytes || bytes <= 0) return "–";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : Number(value.toFixed(1))} ${units[unit]}`;
}

const ORDINALS = ["Second", "Third", "Fourth", "Fifth", "Sixth"];

/** The disk Linux runs from: one of its partitions is mounted at /. */
function isSystemDisk(disk: DiskDevice) {
  return disk.partitions.some((partition) => partition.mountpoint === "/" || partition.mountpoint === "/boot");
}

function isPluggedIn(disk: DiskDevice) {
  return disk.isRemovable || disk.mediaType === "removable" || disk.transport === "usb";
}

/** "System disk", "Second disk"… for disks inside the box; the model for one plugged in. */
export function diskNames(disks: DiskDevice[]) {
  const names = new Map<string, string>();
  let ordinal = 0;
  for (const disk of disks) {
    if (isPluggedIn(disk)) names.set(disk.name, disk.model ?? disk.vendor ?? disk.name);
    else if (isSystemDisk(disk)) names.set(disk.name, "System disk");
    else names.set(disk.name, `${ORDINALS[ordinal++] ?? "Another"} disk`);
  }
  return names;
}

function diskIcon(disk: DiskDevice): HomeioIconName {
  if (isPluggedIn(disk)) return "usb-drive";
  return disk.mediaType === "hdd" ? "hdd" : "disk-nvme";
}

function partitionName(partition: DiskPartition) {
  return partition.label ? `${partition.name} · ${partition.label}` : partition.name;
}

function usedOn(partition: DiskPartition, volumes: StorageVolumeMetrics[]) {
  const volume = volumes.find(
    (entry) => entry.device === partition.device || (partition.mountpoint && entry.mountPath === partition.mountpoint),
  );
  return volume ? volume.usedBytes : null;
}

/** Partitions cut on the disk itself: what takes room in the bar. Volumes inside them (LVM, LUKS) don't. */
function topLevel(disk: DiskDevice) {
  return disk.partitions.filter((partition) => partition.parent === null);
}

function childrenOf(disk: DiskDevice, partition: DiskPartition) {
  return disk.partitions.filter((entry) => entry.parent === partition.name);
}

/** What a partition holds, counting the volumes built inside it: nvme0n1p3 shows what its LVM volume uses. */
function usedWithin(disk: DiskDevice, partition: DiskPartition, volumes: StorageVolumeMetrics[]): number | null {
  const own = usedOn(partition, volumes);
  if (own !== null) return own;
  const inside = childrenOf(disk, partition)
    .map((child) => usedWithin(disk, child, volumes))
    .filter((used): used is number => used !== null);
  return inside.length ? inside.reduce((sum, used) => sum + used, 0) : null;
}

function depthOf(disk: DiskDevice, partition: DiskPartition) {
  let depth = 0;
  for (let parent = partition.parent; parent; depth++) {
    parent = disk.partitions.find((entry) => entry.name === parent)?.parent ?? null;
  }
  return depth;
}

/** Not a filesystem but a container for one, or swap: formatting or mounting it is never what anyone means. */
const CONTAINER_FSTYPES = new Set(["LVM2_member", "crypto_LUKS", "linux_raid_member", "swap"]);

function holdsVolumes(disk: DiskDevice, partition: DiskPartition) {
  return CONTAINER_FSTYPES.has(partition.fstype ?? "") || childrenOf(disk, partition).length > 0;
}

/** Same list the server refuses to touch. */
const SYSTEM_MOUNTPOINTS = new Set(["/", "/boot", "/boot/efi", "/etc", "/usr", "/var", "/home"]);

function smartLine(smart: DiskMonitorEntry | undefined) {
  if (!smart) return null;
  const parts = [];
  if (smart.temperatureCelsius !== null) parts.push(`${smart.temperatureCelsius} °C`);
  if (smart.health === "healthy") parts.push("no errors in SMART");
  else if (smart.health === "degraded") parts.push("SMART reports errors");
  return parts.join(" · ") || null;
}

const PILL = "h-11 shrink-0 rounded-full px-5 text-[15px] font-bold whitespace-nowrap transition-colors disabled:opacity-50";
const SMALL = "h-8 shrink-0 rounded-full bg-surface-2 px-3.5 text-[13px] font-bold whitespace-nowrap hover:bg-surface-3 disabled:opacity-50";

function DiskListItem({
  disk,
  name,
  smart,
  selected,
  onSelect,
  onEject,
}: {
  disk: DiskDevice;
  name: string;
  smart: DiskMonitorEntry | undefined;
  selected: boolean;
  onSelect: () => void;
  onEject?: () => void;
}) {
  const fs = disk.partitions.find((partition) => partition.fstype)?.fstype;
  const sub = isPluggedIn(disk)
    ? [disk.name, formatDiskSize(disk.sizeBytes), fs].filter(Boolean).join(" · ")
    : isSystemDisk(disk)
      ? `${disk.name} · ${formatDiskSize(disk.sizeBytes)}`
      : [formatDiskSize(disk.sizeBytes), disk.mediaType === "nvme" ? "NVMe" : disk.mediaType === "hdd" ? "Hard disk" : "SSD"].join(" · ");
  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-[18px] p-3 transition-colors",
        selected ? "bg-surface shadow-[var(--shadow-hairline)]" : "hover:bg-hover",
      )}
    >
      <button type="button" onClick={onSelect} aria-current={selected ? "true" : undefined} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <HomeioIcon name={diskIcon(disk)} size={46} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[15px] font-extrabold">{name}</span>
          <span className="truncate text-xs font-semibold text-fg-2">{sub}</span>
        </span>
      </button>
      {onEject ? (
        <button type="button" onClick={onEject} className={SMALL}>
          Eject
        </button>
      ) : isSystemDisk(disk) ? (
        <span className="flex h-7 items-center rounded-full bg-surface-2 px-3 text-[13px] font-extrabold text-fg-2">System</span>
      ) : smart?.health === "healthy" ? (
        <span className="flex h-7 items-center gap-1.5 rounded-full bg-ok-soft px-3 text-[13px] font-extrabold text-ok-ink">
          <span className="size-[7px] rounded-full bg-ok" />
          Healthy
        </span>
      ) : smart?.health === "degraded" ? (
        <span className="flex h-7 items-center rounded-full bg-danger-soft px-3 text-[13px] font-extrabold text-danger-ink">Check it</span>
      ) : null}
    </div>
  );
}

function PartitionBar({ disk, volumes }: { disk: DiskDevice; volumes: StorageVolumeMetrics[] }) {
  const segments = topLevel(disk);
  const total = disk.sizeBytes ?? segments.reduce((sum, partition) => sum + (partition.sizeBytes ?? 0), 0);
  if (!total) return null;
  const used = segments.reduce((sum, partition) => sum + (partition.sizeBytes ?? 0), 0);
  const free = Math.max(0, total - used);
  const label = segments
    .map((partition, index) => `Partition ${index + 1} uses ${formatDiskSize(partition.sizeBytes)}`)
    .concat(free > total * 0.01 ? [`${formatDiskSize(free)} free`] : [])
    .join(", ");
  return (
    <div className="rounded-[22px] bg-surface p-[18px] shadow-[var(--shadow-hairline)]">
      <div role="img" aria-label={label} className="flex h-14 gap-1">
        {segments.map((partition) => {
          const share = ((partition.sizeBytes ?? 0) / total) * 100;
          const usedBytes = usedWithin(disk, partition, volumes);
          const fill = usedBytes !== null && partition.sizeBytes ? (usedBytes / partition.sizeBytes) * 100 : null;
          // A 1 GB boot partition next to 500 GB gets a sliver: "n…" helps no one, the table names it.
          const small = share < 8;
          const name = [partition.label ?? partition.name, partition.fstype].filter(Boolean).join(" · ");
          return (
            <span
              key={partition.name}
              title={`${name} · ${formatDiskSize(partition.sizeBytes)}`}
              className={cn(
                "relative flex shrink-0 flex-col justify-center overflow-hidden rounded-[14px] bg-accent-fill text-white",
                small ? "min-w-3" : "min-w-[56px] px-4",
              )}
              style={{ width: `${share}%` }}
            >
              {fill !== null ? (
                <span className="absolute inset-x-0 bottom-0 h-1.5 bg-white/25">
                  <span className="block h-1.5 bg-white" style={{ width: `${fill}%` }} />
                </span>
              ) : null}
              {small ? null : (
                <>
                  <span className="relative truncate text-sm font-extrabold">{name}</span>
                  <span className="relative truncate text-xs font-semibold opacity-85">
                    {formatDiskSize(partition.sizeBytes)}
                    {usedBytes !== null ? ` · ${formatDiskSize(usedBytes)} used` : ""}
                  </span>
                </>
              )}
            </span>
          );
        })}
        {free > total * 0.01 ? (
          <span className="flex min-w-[96px] flex-1 flex-col justify-center rounded-[14px] border-2 border-dashed border-fg-2 px-4 text-fg-2">
            <span className="text-sm font-extrabold">Free space</span>
            <span className="text-xs font-semibold">{formatDiskSize(free)}</span>
          </span>
        ) : null}
      </div>
    </div>
  );
}

type Pending =
  | { kind: "format"; partition: DiskPartition }
  | { kind: "mount"; partition: DiskPartition }
  | { kind: "wipe" }
  | null;

const FORMATS: { id: DiskFilesystem; label: string; detail: string; recommended?: boolean }[] = [
  { id: "ext4", label: "ext4", detail: "Best for the server and its apps", recommended: true },
  { id: "exfat", label: "exFAT", detail: "Also opens on Windows and Mac" },
  { id: "ntfs", label: "NTFS", detail: "For a disk you move to Windows" },
];

function mountPathFor(name: string) {
  const clean = name.trim().replace(/[^A-Za-z0-9 _-]/g, "").trim();
  return clean ? `/DATA/${clean}` : null;
}

/** "Format a partition": pick a format and a name, then confirm with the password. */
export function FormatDialog({
  partition,
  diskName,
  usedBytes,
  onClose,
}: {
  partition: DiskPartition;
  diskName: string;
  usedBytes: number | null;
  onClose: () => void;
}) {
  const format = useDiskFormat();
  const mount = useDiskMount();
  const [filesystem, setFilesystem] = useState<DiskFilesystem>("ext4");
  const [name, setName] = useState(partition.label ?? "");
  const [mountAtStart, setMountAtStart] = useState(true);
  const mountPath = mountPathFor(name);
  const shownName = partition.label ?? partition.name;
  const busy = format.isPending || mount.isPending;

  async function submit() {
    try {
      await format.mutateAsync({ device: partition.device, filesystem, label: name.trim() || undefined });
      if (mountAtStart && mountPath) {
        await mount.mutateAsync({ device: partition.device, mountPoint: mountPath, addToFstab: true });
      }
      toast.success(`${shownName} is formatted as ${filesystem}`);
      onClose();
    } catch (error) {
      if (!isElevationCancelled(error)) toast.error(error instanceof Error ? error.message : "The format didn’t finish.");
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent showCloseButton={false} className="gap-[18px] p-7 pb-6 font-sans sm:max-w-[600px]">
        <div className="flex items-center gap-3.5">
          <HomeioIcon name="disk-nvme" size={56} />
          <div className="flex min-w-0 flex-col gap-1">
            <DialogTitle className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">Format {shownName}</DialogTitle>
            <DialogDescription className="text-[15px] font-medium text-fg-2">
              {partition.name} on the {diskName.toLowerCase()} · {formatDiskSize(partition.sizeBytes)}
            </DialogDescription>
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <span className="text-sm font-extrabold">Format</span>
          <div role="radiogroup" aria-label="Format" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {FORMATS.map((item) => (
              <label
                key={item.id}
                className={cn(
                  "flex cursor-pointer flex-col gap-1 rounded-[18px] border-2 p-3.5",
                  filesystem === item.id ? "border-accent-fill bg-accent-soft" : "border-line hover:bg-hover",
                )}
              >
                <input type="radio" name="format" className="peer sr-only" checked={filesystem === item.id} onChange={() => setFilesystem(item.id)} />
                <span className="flex flex-wrap items-center gap-2 text-base font-extrabold">
                  <span
                    aria-hidden
                    className={cn(
                      "size-[18px] shrink-0 rounded-full",
                      filesystem === item.id ? "border-[6px] border-accent-fill" : "border-2 border-fg-2",
                    )}
                  />
                  {item.label}
                  {item.recommended ? (
                    <span className="flex h-6 items-center rounded-full bg-ok-soft px-2.5 text-xs font-extrabold text-ok-ink">Recommended</span>
                  ) : null}
                </span>
                <span className="text-[13px] font-semibold text-fg-2">{item.detail}</span>
              </label>
            ))}
          </div>
        </div>
        <label className="flex flex-col gap-2 text-sm font-extrabold">
          Name
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={16}
            className="h-12 rounded-[14px] border border-line-strong bg-surface px-4 text-[15px] font-semibold outline-none focus:border-2 focus:border-accent-fill"
          />
        </label>
        {mountPath ? (
          <div className="flex items-center gap-3">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-[15px] font-extrabold">Mount at {mountPath} when the server starts</span>
              <span className="text-[13px] font-semibold text-fg-2">Apps that keep data there find it after every restart.</span>
            </span>
            <Switch checked={mountAtStart} onCheckedChange={setMountAtStart} aria-label={`Mount at ${mountPath} when the server starts`} />
          </div>
        ) : null}
        <div role="alert" className="flex gap-3 rounded-[18px] bg-danger-soft px-4 py-3.5 text-danger-ink">
          <span className="text-lg font-black">!</span>
          <span className="flex flex-col gap-0.5">
            <span className="text-[15px] font-extrabold">
              {usedBytes ? `Erases ${formatDiskSize(usedBytes)} of files on ${shownName}` : `Erases everything on ${shownName}`}
            </span>
            <span className="text-[13px] font-semibold">
              {partition.mountpoint ? `Apps reading ${partition.mountpoint} lose it while it runs.` : "It can’t be undone."}
            </span>
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="min-w-0 flex-1 text-[13px] font-semibold text-fg-2">Next, you confirm with your password.</span>
          <button type="button" onClick={onClose} disabled={busy} className={cn(PILL, "bg-surface-2 hover:bg-surface-3")}>
            Cancel
          </button>
          <button type="button" onClick={() => void submit()} disabled={busy} className={cn(PILL, "bg-[#D92D20] font-extrabold text-white hover:brightness-110")}>
            {busy ? "Formatting…" : "Format…"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function MountDialog({ partition, onClose }: { partition: DiskPartition; onClose: () => void }) {
  const mount = useDiskMount();
  const [path, setPath] = useState(mountPathFor(partition.label ?? partition.name) ?? "/DATA/Disk");
  const [atStart, setAtStart] = useState(true);

  async function submit() {
    try {
      await mount.mutateAsync({ device: partition.device, mountPoint: path.trim(), addToFstab: atStart });
      toast.success(`${partition.label ?? partition.name} is at ${path.trim()}`);
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The mount didn’t work.");
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent showCloseButton={false} className="gap-4 font-sans sm:max-w-[480px]">
        <DialogTitle className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">Mount {partition.label ?? partition.name}</DialogTitle>
        <DialogDescription className="text-[15px] font-medium text-fg-2">Its files then show in Files at this folder.</DialogDescription>
        <label className="flex flex-col gap-2 text-sm font-extrabold">
          Folder
          <input
            value={path}
            onChange={(event) => setPath(event.target.value)}
            className="h-12 rounded-[14px] border border-line-strong bg-surface px-4 font-mono text-[15px] outline-none focus:border-2 focus:border-accent-fill"
          />
        </label>
        <div className="flex items-center gap-3">
          <span className="min-w-0 flex-1 text-[15px] font-extrabold">Mount it when the server starts</span>
          <Switch checked={atStart} onCheckedChange={setAtStart} aria-label="Mount it when the server starts" />
        </div>
        <div className="flex justify-end gap-2.5">
          <button type="button" onClick={onClose} className={cn(PILL, "bg-surface-2 hover:bg-surface-3")}>
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={mount.isPending || !path.trim().startsWith("/")}
            className={cn(PILL, "bg-accent-fill font-extrabold text-white hover:brightness-110")}
          >
            {mount.isPending ? "Mounting…" : "Mount"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function DiskDetail({
  disk,
  name,
  smart,
  volumes,
  readOnly,
}: {
  disk: DiskDevice;
  name: string;
  smart: DiskMonitorEntry | undefined;
  volumes: StorageVolumeMetrics[];
  readOnly: boolean;
}) {
  const [pending, setPending] = useState<Pending>(null);
  const unmount = useDiskUnmount();
  const wipe = useDiskWipe();
  const create = useDiskCreatePartition();
  const system = isSystemDisk(disk);
  const partitioned = topLevel(disk).reduce((sum, partition) => sum + (partition.sizeBytes ?? 0), 0);
  const free = disk.sizeBytes ? disk.sizeBytes - partitioned : 0;
  const hasFree = disk.sizeBytes !== null && free > disk.sizeBytes * 0.01 && free > 64 * MIB;
  const subtitle = [disk.name, disk.model, formatDiskSize(disk.sizeBytes), smartLine(smart)].filter(Boolean).join(" · ");

  async function run(action: () => Promise<unknown>, done: string) {
    try {
      await action();
      toast.success(done);
    } catch (error) {
      if (!isElevationCancelled(error)) toast.error(error instanceof Error ? error.message : "That didn’t work.");
    }
  }

  const tiles = [
    smart?.temperatureCelsius != null ? { icon: "metric-temperature" as const, label: "Temperature", value: `${smart.temperatureCelsius} °C`, hint: "Right now" } : null,
    smart?.powerOnHours != null
      ? {
          icon: "clock" as const,
          label: "Powered on",
          value: `${smart.powerOnHours.toLocaleString()} h`,
          hint: smart.powerOnHours < 24 * 45 ? `About ${Math.max(1, Math.round(smart.powerOnHours / 24))} days` : `About ${Math.round(smart.powerOnHours / (24 * 30))} months`,
        }
      : null,
    smart?.health && smart.health !== "unknown"
      ? {
          icon: "category-security" as const,
          label: "Health",
          value: smart.health === "healthy" ? "Good" : "Errors",
          hint: smart.health === "healthy" ? "SMART check passed" : "SMART reports errors",
        }
      : null,
  ].filter((tile): tile is NonNullable<typeof tile> => tile !== null);

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto py-[18px] pr-5 pl-1">
      <div className="flex flex-wrap items-end gap-2.5">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h1 className="truncate text-[32px] leading-tight font-extrabold tracking-[-0.02em]">{name}</h1>
          <span className="truncate text-sm font-semibold text-fg-2">{subtitle}</span>
        </div>
        {!system ? (
          <button type="button" disabled={readOnly} onClick={() => setPending({ kind: "wipe" })} className={cn(PILL, "bg-surface-2 hover:bg-surface-3")}>
            Wipe disk
          </button>
        ) : null}
      </div>

      <PartitionBar disk={disk} volumes={volumes} />

      <div className="overflow-x-auto rounded-[20px] bg-surface shadow-[var(--shadow-hairline)]">
        <div className="min-w-[700px]">
          <div className="grid h-10 grid-cols-[1.4fr_0.7fr_1.2fr_0.8fr_1fr_196px] items-center border-b border-line px-4 text-[13px] font-bold text-fg-2">
            <span>Partition</span>
            <span>Format</span>
            <span>Mounted at</span>
            <span>Size</span>
            <span>Used</span>
            <span />
          </div>
          {disk.partitions.map((partition) => {
            const used = usedOn(partition, volumes);
            const busy = (partition.mountpoint !== null && SYSTEM_MOUNTPOINTS.has(partition.mountpoint)) || holdsVolumes(disk, partition);
            const plain = partition.type === "part" && !busy;
            // Nothing on the disk Linux runs from gets formatted, whatever the partition.
            const canFormat = plain && !system;
            const canMount = plain && !partition.mountpoint && Boolean(partition.fstype);
            const canUnmount = Boolean(partition.mountpoint) && !busy;
            const depth = depthOf(disk, partition);
            return (
              <div key={partition.name} className="grid min-h-[52px] grid-cols-[1.4fr_0.7fr_1.2fr_0.8fr_1fr_196px] items-center border-b border-line px-4 text-sm font-semibold last:border-b-0">
                <span className="flex min-w-0 items-center gap-2 font-extrabold" style={{ paddingLeft: depth * 20 }}>
                  {depth > 0 ? <span className="shrink-0 text-fg-2">↳</span> : <span className="size-2.5 shrink-0 rounded-[3px] bg-accent-fill" />}
                  <span className="truncate">{partitionName(partition)}</span>
                </span>
                <span>{partition.fstype ?? "–"}</span>
                <span className="truncate font-mono text-[13px]">{partition.mountpoint ?? "Not mounted"}</span>
                <span>{formatDiskSize(partition.sizeBytes)}</span>
                <span>{used !== null ? `${formatDiskSize(used)} used` : "–"}</span>
                <span className="flex justify-end gap-1.5">
                  {canFormat ? (
                    <button type="button" disabled={readOnly} onClick={() => setPending({ kind: "format", partition })} className={SMALL}>
                      Format
                    </button>
                  ) : null}
                  {canUnmount ? (
                    <button
                      type="button"
                      disabled={readOnly || unmount.isPending}
                      onClick={() => void run(() => unmount.mutateAsync({ device: partition.device }), `${partition.label ?? partition.name} is unmounted`)}
                      className={SMALL}
                    >
                      Unmount
                    </button>
                  ) : canMount ? (
                    <button type="button" disabled={readOnly} onClick={() => setPending({ kind: "mount", partition })} className={SMALL}>
                      Mount
                    </button>
                  ) : null}
                </span>
              </div>
            );
          })}
          {hasFree ? (
            <div className="grid min-h-[52px] grid-cols-[1.4fr_0.7fr_1.2fr_0.8fr_1fr_196px] items-center px-4 text-sm font-semibold text-fg-2">
              <span className="flex items-center gap-2 font-extrabold">
                <span className="size-2.5 shrink-0 rounded-[3px] border-2 border-dashed border-fg-2" />
                Free space
              </span>
              <span>–</span>
              <span>Not used yet</span>
              <span>{formatDiskSize(free)}</span>
              <span>–</span>
              <span className="flex justify-end">
                <button
                  type="button"
                  disabled={readOnly || create.isPending}
                  onClick={() =>
                    void run(
                      () => create.mutateAsync({ disk: disk.device, start: `${Math.ceil(partitioned / MIB) + 1}MiB`, end: "100%" }),
                      "A partition fills the free space",
                    )
                  }
                  className={SMALL}
                >
                  Create partition
                </button>
              </span>
            </div>
          ) : null}
          {disk.partitions.length === 0 && !hasFree ? (
            <p className="px-4 py-4 text-sm font-semibold text-fg-2">No partition on this disk.</p>
          ) : null}
        </div>
      </div>

      {tiles.length > 0 ? (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {tiles.map((tile) => (
            <div key={tile.label} className="flex flex-col gap-1 rounded-[20px] bg-surface px-4 py-3.5 shadow-[var(--shadow-hairline)]">
              <span className="flex items-center gap-2 text-[13px] font-bold text-fg-2">
                <HomeioIcon name={tile.icon} size={24} />
                {tile.label}
              </span>
              <span className="text-[22px] font-extrabold">{tile.value}</span>
              <span className="text-xs font-semibold text-fg-2">{tile.hint}</span>
            </div>
          ))}
        </div>
      ) : null}

      {pending?.kind === "format" ? (
        <FormatDialog
          partition={pending.partition}
          diskName={name}
          usedBytes={usedOn(pending.partition, volumes)}
          onClose={() => setPending(null)}
        />
      ) : null}
      {pending?.kind === "mount" ? <MountDialog partition={pending.partition} onClose={() => setPending(null)} /> : null}
      <AlertDialog open={pending?.kind === "wipe"} onOpenChange={(open) => !open && setPending(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Wipe the {name.toLowerCase()}?</AlertDialogTitle>
            <AlertDialogDescription>
              Every partition and every file on {disk.name} is erased. Next, you confirm with your password.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-danger-fill text-white hover:brightness-110"
              onClick={() => void run(() => wipe.mutateAsync({ disk: disk.device }), `${name} is wiped`)}
            >
              Wipe disk
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export function DiskManager() {
  const { data, isLoading } = useDisks();
  const monitor = useDiskMonitor(true);
  const { data: metrics } = useSystemMetrics();
  const unmount = useDiskUnmount();
  const [selected, setSelected] = useState<string | null>(null);

  const disks = data?.disks ?? [];
  const names = diskNames(disks);
  const inside = disks.filter((disk) => !isPluggedIn(disk));
  const plugged = disks.filter(isPluggedIn);
  // A second disk is what you came for, more often than the system one.
  const active =
    disks.find((disk) => disk.name === selected) ?? inside.find((disk) => !isSystemDisk(disk)) ?? disks[0] ?? null;
  const smartFor = (disk: DiskDevice) => monitor.data?.disks.find((entry) => entry.name === disk.name);
  const volumes = metrics?.storage?.volumes ?? [];

  async function eject(disk: DiskDevice) {
    try {
      for (const partition of disk.partitions.filter((entry) => entry.mountpoint)) {
        await unmount.mutateAsync({ device: partition.device });
      }
      toast.success(`${names.get(disk.name)} can be unplugged`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "It didn’t eject.");
    }
  }

  const item = (disk: DiskDevice) => (
    <DiskListItem
      key={disk.name}
      disk={disk}
      name={names.get(disk.name) ?? disk.name}
      smart={smartFor(disk)}
      selected={disk.name === active?.name}
      onSelect={() => setSelected(disk.name)}
      onEject={isPluggedIn(disk) && !data?.readOnly ? () => void eject(disk) : undefined}
    />
  );

  return (
    <div className="flex h-full px-3 pb-3 font-sans text-fg">
      <div className="@container/disks flex min-h-0 flex-1 overflow-hidden rounded-[22px] bg-bg">
        <nav aria-label="Disks" className="flex w-[300px] shrink-0 flex-col gap-1 overflow-y-auto px-3 py-4">
          {isLoading ? <p className="px-3 py-2 text-sm font-semibold text-fg-2">Looking for disks…</p> : null}
          {inside.length > 0 ? <span className="px-3 pt-1 pb-2 text-xs font-extrabold text-fg-2">Inside the box</span> : null}
          {inside.map(item)}
          {plugged.length > 0 ? <span className="px-3 pt-3.5 pb-2 text-xs font-extrabold text-fg-2">Plugged in</span> : null}
          {plugged.map(item)}
          {data?.readOnly ? (
            <p className="mt-auto px-3 pt-4 text-xs font-semibold text-fg-2">
              Homeio runs in Docker here, so disks are shown read-only: formatting, partitioning, mounting and wiping need
              the script install on the host.
            </p>
          ) : null}
        </nav>
        {active ? (
          <DiskDetail
            key={active.name}
            disk={active}
            name={names.get(active.name) ?? active.name}
            smart={smartFor(active)}
            volumes={volumes}
            readOnly={Boolean(data?.readOnly)}
          />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
            <HomeioIcon name="data-disk" size={72} className="opacity-60" />
            <p className="max-w-[420px] text-[15px] font-semibold text-fg-2">{isLoading ? "Looking for disks…" : (data?.unavailableReason ?? "No disks found.")}</p>
          </div>
        )}
      </div>
    </div>
  );
}
