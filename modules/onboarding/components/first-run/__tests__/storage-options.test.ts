import { describe, expect, it } from "vitest";
import type { DiskDevice } from "@/lib/shared/contracts/disks";
import { storageOptions } from "../time-step";

const part = (name: string, mountpoint: string | null) =>
  ({ name, device: `/dev/${name}`, number: null, fstype: "ext4", label: null, uuid: null, sizeBytes: 1e9, mountpoint, type: "part", parent: null, ro: false });

describe("storageOptions", () => {
  it("offers the system volume and data disks, never /boot, the EFI partition or swap", () => {
    const disks = [
      { name: "nvme0n1", model: "SK hynix", partitions: [part("p1", "/boot/efi"), part("p2", "/boot"), part("p3", null), part("lv", "/"), part("sw", "[SWAP]")] },
      { name: "sda", model: "WD", partitions: [part("sda1", "/mnt/data")] },
    ] as unknown as DiskDevice[];

    expect(storageOptions(disks).map((o) => o.mountpoint)).toEqual(["/", "/mnt/data"]);
  });

  it("offers nothing in Docker, where lsblk shows the files Docker mounts", () => {
    const disks = [{ name: "vda", model: null, partitions: [part("vda1", "/etc/resolv.conf")] }] as unknown as DiskDevice[];
    expect(storageOptions(disks)).toEqual([]);
  });
});
