import { describe, expect, it } from "vitest";
import type { DiskDevice } from "@/lib/shared/contracts/disks";
import { diskNames, formatDiskSize } from "@/modules/system/components/disk-manager";

const disk = (name: string, extra: Partial<DiskDevice> = {}): DiskDevice => ({
  name,
  device: `/dev/${name}`,
  model: null,
  vendor: null,
  serial: null,
  sizeBytes: 931_000_000_000,
  mediaType: "nvme",
  transport: "nvme",
  isRemovable: false,
  partitions: [],
  ...extra,
});

describe("disk names", () => {
  it("names the system disk, numbers the others and keeps a USB stick's model", () => {
    const names = diskNames([
      disk("nvme0n1", { partitions: [{ name: "nvme0n1p2", device: "/dev/nvme0n1p2", number: 2, fstype: "ext4", label: null, uuid: null, sizeBytes: 1, mountpoint: "/", type: "part", parent: null, ro: false }] }),
      disk("nvme1n1"),
      disk("sda", { isRemovable: true, transport: "usb", model: "SanDisk Ultra" }),
    ]);
    expect([...names.values()]).toEqual(["System disk", "Second disk", "SanDisk Ultra"]);
    expect(formatDiskSize(931_000_000_000)).toBe("931 GB");
  });
});
