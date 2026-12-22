import "server-only";

import { constants } from "node:fs";
import { mkdir, open, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { memoizeAsync } from "@/lib/server/cache/memoize-async";
import * as storage from "@/lib/server/platform/storage";
import type {
  DiskDevice,
  DiskFilesystem,
  DiskListResponse,
  DiskMediaType,
  DiskPartition,
} from "@/lib/shared/contracts/disks";
import { pauseLocalFolderShares, restoreLocalFolderShares } from "@/lib/server/modules/files/local-sharing";
import { isContainerRuntime } from "@/lib/server/modules/system/update-service";
import { writeFileAtomic } from "@/lib/server/storage/write-file-atomic";
import { isCommandMissing, ProcessError } from "@/lib/server/platform/process";

/**
 * The request is the problem: a device path that is not one, a label with a
 * newline in it, a partition that is mounted, the disk the system boots from.
 *
 * Every one of these was a plain `Error` whose only distinguishing feature was
 * how its message began. One route checked three prefixes and answered 400;
 * the other five checked nothing and answered 500 with a fixed sentence, so
 * "you gave me a bad path" reached the browser as "the server broke" and the
 * reason was dropped on the floor. A type says it once, for all of them.
 */
export class DiskRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DiskRequestError";
  }
}

/**
 * The status and message a disk route should answer with.
 *
 * A tool's own words beat a fixed sentence: "The file /dev/nvme0n1p1 does not
 * exist" tells the user what to do, "Failed to format partition" does not. It
 * is the last line that carries it — mkfs opens with its version banner.
 */
export function describeDiskFailure(
  error: unknown,
  fallback: string,
): { status: number; message: string } {
  if (error instanceof DiskRequestError) {
    return { status: 400, message: error.message };
  }

  if (error instanceof ProcessError) {
    // Its own diagnosis when it has one — the last line, because mkfs opens
    // with a version banner. A timeout and a missing binary say so in the
    // message rather than on stderr, so those pass through too. What is left
    // is Node's "Command failed", which says less than naming the operation.
    const said = error.stderr.split("\n").map((line) => line.trim()).filter(Boolean).pop();
    if (said) return { status: 500, message: said };
    if (error.timedOut || error.code === "ENOENT") {
      return { status: 500, message: error.message };
    }
    return { status: 500, message: fallback };
  }

  return { status: 500, message: fallback };
}

// The Disks tab polls every few seconds per open window. Plugging a disk in
// shows up within DISK_LIST_TTL_MS; Homeio's own disk commands drop the cache.
const DISK_LIST_TTL_MS = 5_000;

// ─── lsblk types ─────────────────────────────────────────────────────────────

type LsblkChild = {
  name: string;
  size: number | null;
  type: string;
  fstype: string | null;
  label: string | null;
  uuid: string | null;
  mountpoint: string | null;
  // lsblk ≥ 2.37: every mount of the device. `mountpoint` alone is one of them
  // at random (a bind mount, not /), which put app data outside /DATA.
  mountpoints?: (string | null)[];
  ro: boolean | string;
  parttype: string | null;
  children?: LsblkChild[];
};

type LsblkDevice = {
  name: string;
  model: string | null;
  vendor: string | null;
  serial: string | null;
  size: number | null;
  type: string;
  tran: string | null;
  rm: boolean;
  rota: boolean;
  children?: LsblkChild[];
};

type LsblkOutput = { blockdevices: LsblkDevice[] };

// ─── helpers ──────────────────────────────────────────────────────────────────

function parsePartitionInfo(name: string): { disk: string; number: number } | null {
  // NVMe / eMMC: nvme0n1p2, mmcblk0p1
  const nvme = name.match(/^((?:nvme|mmcblk)\d+(?:n\d+)?)p(\d+)$/);
  if (nvme) return { disk: nvme[1]!, number: parseInt(nvme[2]!, 10) };
  // SATA / SCSI / VirtIO: sda1, vda2, xda10
  const sata = name.match(/^([a-z]+?)(\d+)$/);
  if (sata) return { disk: sata[1]!, number: parseInt(sata[2]!, 10) };
  return null;
}

function mediaTypeFromDevice(dev: LsblkDevice): DiskMediaType {
  if (dev.rm || dev.tran === "usb") return "removable";
  if (dev.tran === "nvme") return "nvme";
  if (dev.rota === false) return "ssd";
  if (dev.rota === true) return "hdd";
  return "unknown";
}

// ─── list ─────────────────────────────────────────────────────────────────────

async function readLsblk(): Promise<LsblkOutput> {
  const columns = [
    "NAME", "MODEL", "VENDOR", "SERIAL", "SIZE", "TYPE", "FSTYPE",
    "LABEL", "UUID", "MOUNTPOINT", "TRAN", "RM", "RO", "ROTA", "PARTTYPE",
  ];
  let stdout: string;
  try {
    stdout = await storage.listBlockDevices([...columns, "MOUNTPOINTS"]);
  } catch (error) {
    // util-linux before 2.37 (Raspberry Pi OS bullseye) has no MOUNTPOINTS column.
    if (isCommandMissing(error)) throw error;
    stdout = await storage.listBlockDevices(columns);
  }
  return JSON.parse(stdout) as LsblkOutput;
}

/** The mount to show for a device: / or /DATA when it holds them, else lsblk's pick. */
function primaryMountpoint(c: LsblkChild): string | null {
  const all = (c.mountpoints ?? []).filter((m): m is string => !!m);
  return all.find((m) => m === "/") ?? all.find((m) => m === "/DATA") ?? c.mountpoint ?? all[0] ?? null;
}

const cachedLsblk = memoizeAsync(readLsblk, DISK_LIST_TTL_MS);

/** Drops the cached disk list, so the next read shows a disk that was just changed or plugged in. */
export function invalidateDiskList() {
  cachedLsblk.invalidate();
}

/** Runs a change to the disks, then drops the cached disk list. */
async function changeDisks<T>(change: () => Promise<T>): Promise<T> {
  try {
    return await change();
  } finally {
    invalidateDiskList();
  }
}

function describeDiskListFailure(error: unknown) {
  if (process.platform !== "linux") {
    return "Disk management needs a Linux server.";
  }
  if (isCommandMissing(error)) {
    return isContainerRuntime()
      ? "lsblk is missing from this container image, so disks cannot be listed."
      : "lsblk is not installed. Install util-linux (for example: sudo apt install util-linux) to list disks.";
  }
  return `Could not read the disk list: ${error instanceof Error ? error.message : String(error)}`;
}

/** The disk list plus, when it could not be read, the reason, for the Disks tab. */
export async function getDiskInventory(): Promise<DiskListResponse> {
  const readOnly = isContainerRuntime();
  try {
    return { disks: parseDisks(await cachedLsblk()), unavailableReason: null, readOnly };
  } catch (error) {
    return { disks: [], unavailableReason: describeDiskListFailure(error), readOnly };
  }
}

export async function listDisks(): Promise<DiskDevice[]> {
  try {
    // Always fresh: wipeDisk relies on it to refuse a disk that is mounted right now.
    return parseDisks(await readLsblk());
  } catch {
    return [];
  }
}

function parseDisks(parsed: LsblkOutput): DiskDevice[] {

  const disks: DiskDevice[] = [];

  for (const dev of parsed.blockdevices ?? []) {
    if (dev.type !== "disk") continue;
    // Not disks you can store on: loop images, RAM disks, zram swap, and empty
    // network block devices (nbd*), which lsblk lists at size 0.
    if (/^(loop|ram|zram|nbd)/.test(dev.name)) continue;
    if (!dev.size) continue;

    // LVM and LUKS volumes sit under their partition (Ubuntu puts / on
    // nvme0n1p3 → ubuntu--vg-ubuntu--lv), so walk the whole tree.
    const flatten = (children: LsblkChild[] = [], parent: string | null = null): { c: LsblkChild; parent: string | null }[] =>
      children.flatMap((c) => [{ c, parent }, ...flatten(c.children, c.name)]);
    const partitions: DiskPartition[] = flatten(dev.children)
      .filter(({ c }) => c.type === "part" || c.type === "lvm" || c.type === "crypt")
      .map(({ c, parent }) => {
        const info = parsePartitionInfo(c.name);
        return {
          name: c.name,
          device: `/dev/${c.name}`,
          number: info?.number ?? null,
          fstype: c.fstype ?? null,
          label: c.label ?? null,
          uuid: c.uuid ?? null,
          sizeBytes: c.size ?? null,
          mountpoint: primaryMountpoint(c),
          type: c.type,
          parent,
          ro: c.ro === true || c.ro === "1",
        };
      });

    disks.push({
      name: dev.name,
      device: `/dev/${dev.name}`,
      model: dev.model?.trim() || null,
      vendor: dev.vendor?.trim() || null,
      serial: dev.serial?.trim() || null,
      sizeBytes: dev.size ?? null,
      mediaType: mediaTypeFromDevice(dev),
      transport: dev.tran ?? null,
      isRemovable: Boolean(dev.rm),
      partitions,
    });
  }

  return disks;
}

// ─── format ───────────────────────────────────────────────────────────────────

const LABEL_FLAG: Record<DiskFilesystem, string> = {
  ext4: "-L",
  ext3: "-L",
  btrfs: "-L",
  xfs: "-L",
  ntfs: "-L",
  vfat: "-n",
  exfat: "-L",
};

const SYSTEM_CRITICAL_MOUNTPOINTS = new Set([
  "/",
  "/boot",
  "/boot/efi",
  "/etc",
  "/usr",
  "/var",
  "/home",
]);

const VALID_DISK_RE = /^\/dev\/(?:sd[a-z]+|nvme\d+n\d+|vd[a-z]+|mmcblk\d+|xvd[a-z]+)$/;
const VALID_PARTITION_RE = /^\/dev\/(?:sd[a-z]+\d+|nvme\d+n\d+p\d+|vd[a-z]+\d+|mmcblk\d+p\d+|xvd[a-z]+\d+)$/;
const VALID_MOUNTPOINT_RE = /^\/[a-zA-Z0-9_\-\.\/]+$/;

// Partitions are mounted inside one of these folders, never on the folder
// itself, so a mount can't hide system files or Homeio's own data. One
// startsWith per branch on purpose: code scanning only trusts the path inside
// the branch where its own check passed, not after a combined condition.
function resolveMountTarget(mountPoint: string): string {
  const resolved = path.resolve(mountPoint);
  if (resolved.startsWith("/mnt/")) return resolved;
  if (resolved.startsWith("/media/")) return resolved;
  if (resolved.startsWith("/srv/")) return resolved;
  if (resolved.startsWith("/DATA/")) return resolved;
  throw new Error("Mount point must be a folder inside /mnt, /media, /srv or /DATA");
}

async function checkDeviceNotMounted(deviceOrDisk: string, isWholeDisk = false): Promise<void> {
  try {
    const mounts = await readFile("/proc/mounts", "utf8");
    const name = deviceOrDisk.replace("/dev/", "");
    for (const line of mounts.split("\n")) {
      const [mountDevice, mountPoint] = line.trim().split(/\s+/);
      if (!mountDevice || !mountPoint) continue;

      const matches = isWholeDisk
        ? mountDevice.startsWith(`/dev/${name}`)
        : mountDevice === deviceOrDisk;

      if (matches) {
        if (SYSTEM_CRITICAL_MOUNTPOINTS.has(mountPoint)) {
          throw new DiskRequestError(`Cannot modify system device containing critical mountpoint (${mountPoint})`);
        }
        throw new DiskRequestError(
          `Cannot modify active mounted device (${mountDevice} mounted on ${mountPoint}). Unmount it first.`,
        );
      }
    }
  } catch (err) {
    if (err instanceof DiskRequestError) throw err;
    // /proc/mounts might not exist on macOS in local dev
  }
  await checkDeviceNotInUse(deviceOrDisk, isWholeDisk);
}

/**
 * Not mounted is not the same as free. Ubuntu's root sits on an LVM volume
 * inside nvme0n1p3, so /proc/mounts names /dev/mapper/…, never the partition,
 * and the partition looks idle while formatting it would erase the system.
 * The kernel lists every LVM, LUKS or RAID volume built on a device under its
 * holders; swap shows up in /proc/swaps.
 */
async function checkDeviceNotInUse(deviceOrDisk: string, isWholeDisk = false): Promise<void> {
  const name = deviceOrDisk.replace("/dev/", "");
  const names = [name];
  if (isWholeDisk) {
    const entries = await readdir(`/sys/class/block/${name}`).catch(() => [] as string[]);
    names.push(...entries.filter((entry) => entry.startsWith(name)));
  }
  for (const entry of names) {
    const holders = await readdir(`/sys/class/block/${entry}/holders`).catch(() => [] as string[]);
    if (holders.length) {
      throw new DiskRequestError(
        `Cannot modify /dev/${entry}: it holds another volume (${holders.join(", ")}), such as LVM, encryption or RAID`,
      );
    }
  }
  const swaps = await readFile("/proc/swaps", "utf8").catch(() => "");
  for (const line of swaps.split("\n").slice(1)) {
    const swapDevice = line.trim().split(/\s+/)[0];
    if (swapDevice && names.some((entry) => swapDevice === `/dev/${entry}`)) {
      throw new DiskRequestError(`Cannot modify ${swapDevice}: it is in use as swap`);
    }
  }
}

export async function formatPartition(
  device: string,
  filesystem: DiskFilesystem,
  label?: string,
): Promise<void> {
  if (!VALID_PARTITION_RE.test(device)) {
    throw new DiskRequestError("Invalid partition device path");
  }

  await checkDeviceNotMounted(device, false);

  const flag = LABEL_FLAG[filesystem];
  const args: string[] = [];

  if (filesystem === "ntfs") args.push("--fast");
  if (label) {
    if (/[\r\n\0]/.test(label)) throw new DiskRequestError("Invalid characters in partition label");
    args.push(flag, label);
  }

  await changeDisks(() => storage.format(device, filesystem, args));
}

// ─── mount ────────────────────────────────────────────────────────────────────

export async function mountPartition(
  device: string,
  mountPoint: string,
  addToFstab = false,
): Promise<void> {
  if (!VALID_PARTITION_RE.test(device)) {
    throw new DiskRequestError("Invalid partition device path");
  }
  if (SYSTEM_CRITICAL_MOUNTPOINTS.has(mountPoint)) {
    throw new DiskRequestError(`Cannot mount partition over critical system directory: ${mountPoint}`);
  }
  if (!VALID_MOUNTPOINT_RE.test(mountPoint) || mountPoint.includes("..")) {
    throw new DiskRequestError("Mount point must be a safe, absolute path without control characters");
  }
  if (/[\r\n\t\s]/.test(device) || /[\r\n\t\s]/.test(mountPoint)) {
    throw new DiskRequestError("Device and mount point cannot contain whitespace or newline characters");
  }

  await checkDeviceNotInUse(device);
  const target = resolveMountTarget(mountPoint);
  await mkdir(target, { recursive: true });
  await changeDisks(() => storage.mount(device, target));
  resumeShares();

  await setFstabEntry(device, target, addToFstab);
}

const FSTAB = "/etc/fstab";

/** The file as it is; empty only when there is none, so an unreadable one is never replaced. */
async function readFstab() {
  return readFile(FSTAB, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
}

/**
 * By UUID, since sdc becomes sdb when another drive is plugged in first.
 * nofail: without it, a server started without the drive stops at a rescue prompt.
 */
async function startupMountLine(device: string, mountPoint: string) {
  const uuid = await storage.readUuid(device).catch(() => null);
  const options = ["defaults,nofail", await storage.ownerOptions(device)].filter(Boolean).join(",");
  return { uuid, line: `${uuid ? `UUID=${uuid}` : device}\t${mountPoint}\tauto\t${options}\t0\t2` };
}

/**
 * Makes /etc/fstab say where this partition mounts at startup, or that it
 * doesn't. Its old line goes: kept, a drive remounted under a new name went
 * back to its old folder at the next boot, and the new folder was left empty.
 */
async function setFstabEntry(device: string, mountPoint: string, atStartup: boolean): Promise<void> {
  if (/[\r\n\t\s]/.test(device) || /[\r\n\t\s]/.test(mountPoint)) {
    throw new DiskRequestError("Invalid characters in fstab entry");
  }

  const existing = await readFstab();
  const { uuid, line: wanted } = await startupMountLine(device, mountPoint);
  let present = false;
  const kept = existing.split("\n").filter((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return true;
    if (atStartup && !present && trimmed === wanted) return (present = true);
    const [entryDev, entryPoint] = trimmed.split(/\s+/);
    // Another drive's startup mount on this folder would cover this one at boot.
    return entryDev !== device && !(uuid && entryDev === `UUID=${uuid}`) && !(atStartup && entryPoint === mountPoint);
  });

  let next = kept.join("\n");
  if (atStartup && !present) {
    if (next.length > 0 && !next.endsWith("\n")) next += "\n";
    next += `${wanted}\n`;
  }
  if (next !== existing) await writeFileAtomic(FSTAB, next, { mode: 0o644 });
}

/**
 * Older versions wrote startup mounts with neither nofail nor a UUID, then
 * without the options that let apps write to exFAT. Once per start, the lines
 * in exactly Homeio's old forms get them, from the next mount on; anyone
 * else's are left as they are.
 */
export async function repairStartupMounts() {
  const existing = await readFstab();
  const mounts = (await readFile("/proc/mounts", "utf8").catch(() => "")).split("\n").map((mount) => mount.split(" "));
  const lines = await Promise.all(
    existing.split("\n").map(async (line) => {
      const [, drive, mountPoint, nofail] = /^(UUID=\S+|\/dev\/\S+)\t(\S+)\tauto\tdefaults(,nofail)?\t0\t2$/.exec(line) ?? [];
      if (!drive || !mountPoint || !(drive.startsWith("UUID=") || VALID_PARTITION_RE.test(drive))) return line;
      // Rewritten from the drive itself only while it is mounted there: a letter may be another drive's by now.
      const device = mounts.find((mount) => mount[1] === mountPoint)?.[0];
      if (device && VALID_PARTITION_RE.test(device)) {
        const { uuid, line: wanted } = await startupMountLine(device, mountPoint);
        if (drive === device || (uuid && drive === `UUID=${uuid}`)) return wanted;
      }
      return nofail ? line : `${drive}\t${mountPoint}\tauto\tdefaults,nofail\t0\t2`;
    }),
  );
  const next = lines.join("\n");
  if (next !== existing) await writeFileAtomic(FSTAB, next, { mode: 0o644 });
}

// ─── unmount ──────────────────────────────────────────────────────────────────

/** Puts back the network shares of a drive that was just mounted. In the background: Samba can take 20 s to answer. */
export function resumeShares() {
  void restoreLocalFolderShares().catch((error) => console.error("[disks] Shares not restored:", error));
}

/** Everywhere a partition is mounted, oldest first: its own folder, then the network shares made of it. */
async function mountsOf(device: string): Promise<string[]> {
  const mounts = await readFile("/proc/mounts", "utf8").catch(() => "");
  return mounts
    .split("\n")
    .map((line) => line.split(" "))
    .filter(([source, mountPoint]) => source === device && mountPoint)
    .map(([, mountPoint]) => mountPoint!.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8))));
}

/**
 * Whether something still has the partition mounted. A running app has its own
 * mount of the drive, in its container: `umount` succeeds here and the app goes
 * on writing. Linux refuses an exclusive open for as long as anyone does.
 */
async function isStillHeld(device: string): Promise<boolean> {
  try {
    await (await open(device, constants.O_RDONLY | constants.O_EXCL)).close();
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EBUSY";
  }
}

const DRIVE_IN_USE = "This drive is still in use. Stop the apps and close the files that use it, then try again.";

/** Unmounts a partition everywhere, or leaves it as it was and says why: "unmounted" must mean it can be unplugged. */
async function releasePartition(device: string): Promise<void> {
  const mounts = await mountsOf(device);
  const critical = mounts.find((mountPoint) => SYSTEM_CRITICAL_MOUNTPOINTS.has(mountPoint));
  if (critical) throw new DiskRequestError(`Cannot unmount critical system directory: ${critical}`);
  const own = mounts[0];
  if (!own) return storage.unmount(device); // umount says it better: "not mounted"

  try {
    await pauseLocalFolderShares(mounts);
    for (const mountPoint of (await mountsOf(device)).reverse()) await storage.unmount(mountPoint);
    if (await isStillHeld(device)) throw new DiskRequestError(DRIVE_IN_USE);
  } catch (error) {
    if (!(await mountsOf(device)).includes(own)) {
      await storage.mount(device, own).catch((failure) => console.error("[disks] Could not mount the drive back:", failure));
    }
    resumeShares();
    if (error instanceof ProcessError && /busy/i.test(error.stderr)) throw new DiskRequestError(DRIVE_IN_USE);
    throw error;
  }
}

export async function unmountPartition(device: string): Promise<void> {
  if (SYSTEM_CRITICAL_MOUNTPOINTS.has(device)) {
    throw new DiskRequestError(`Cannot unmount critical system directory: ${device}`);
  }
  if (!VALID_PARTITION_RE.test(device) && !VALID_MOUNTPOINT_RE.test(device)) {
    throw new DiskRequestError("Invalid device or mount path");
  }
  await changeDisks(() => (device.startsWith("/dev/") ? releasePartition(device) : storage.unmount(device)));
}

// ─── create partition ─────────────────────────────────────────────────────────

export async function createPartition(
  disk: string,
  start: string,
  end: string,
): Promise<void> {
  if (!VALID_DISK_RE.test(disk)) throw new DiskRequestError("Invalid disk device path");
  if (!/^[0-9]+(?:\.[0-9]+)?(?:[kKMGTPE]?i?B|%)?$/.test(start.trim()) ||
      !/^[0-9]+(?:\.[0-9]+)?(?:[kKMGTPE]?i?B|%)?$/.test(end.trim())) {
    throw new DiskRequestError("Invalid partition boundaries");
  }

  // A new table erases the one that is there, and every partition with it:
  // only a disk that carries nothing at all gets one.
  const signatures = await storage.readSignatures(disk);
  if (signatures.length === 0) {
    await checkDeviceNotInUse(disk, true);
    await changeDisks(() => storage.createPartitionTable(disk));
  } else if (!signatures.some((type) => type === "gpt" || type === "dos")) {
    throw new DiskRequestError(`${disk} holds data without a partition table (${signatures.join(", ")}). Wipe the disk first to use it.`);
  }

  await changeDisks(() => storage.createPartition(disk, start.trim(), end.trim()));
}

// ─── delete partition ─────────────────────────────────────────────────────────

export async function deletePartition(device: string): Promise<void> {
  if (!VALID_PARTITION_RE.test(device)) throw new DiskRequestError("Invalid partition device path");

  await checkDeviceNotMounted(device, false);

  const name = device.replace("/dev/", "");
  const info = parsePartitionInfo(name);
  if (!info) throw new DiskRequestError(`Cannot determine partition number from ${device}`);

  const disk = `/dev/${info.disk}`;
  await changeDisks(() => storage.removePartition(disk, info.number));
}

// ─── wipe disk ────────────────────────────────────────────────────────────────

export async function wipeDisk(disk: string): Promise<void> {
  if (!VALID_DISK_RE.test(disk)) {
    throw new DiskRequestError("Invalid disk device path");
  }

  // 1. Guard against mounted partitions in /proc/mounts
  await checkDeviceNotMounted(disk, true);

  // 2. Guard against system partitions / active mountpoints using listDisks()
  const disks = await listDisks();
  const diskName = disk.replace("/dev/", "");
  const matched = disks.find((d) => d.device === disk || d.name === diskName);

  if (matched) {
    for (const part of matched.partitions) {
      if (part.mountpoint) {
        if (SYSTEM_CRITICAL_MOUNTPOINTS.has(part.mountpoint)) {
          throw new DiskRequestError(
            `Cannot wipe system disk containing the operating system (${part.mountpoint})`,
          );
        }
        throw new DiskRequestError(
          `Cannot wipe disk with active mounted partition (${part.device} on ${part.mountpoint}). Unmount all partitions first.`,
        );
      }
    }
  }

  // wipefs removes all filesystem and partition table signatures
  await changeDisks(() => storage.wipeSignatures(disk));
}
