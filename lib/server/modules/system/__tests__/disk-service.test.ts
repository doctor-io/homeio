import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";

const { execFileMock, readFileMock, readdirMock, openMock, shares } = vi.hoisted(() => ({
  openMock: vi.fn(),
  shares: { pause: vi.fn(async () => undefined), restore: vi.fn(async () => undefined) },
  execFileMock: vi.fn(),
  readFileMock: vi.fn(),
  readdirMock: vi.fn(),
}));

vi.mock("node:child_process", () => ({
  execFile: execFileMock,
}));

vi.mock("@/lib/server/modules/files/local-sharing", () => ({ pauseLocalFolderShares: shares.pause, restoreLocalFolderShares: shares.restore }));
vi.mock("@/lib/server/storage/write-file-atomic", () => ({ writeFileAtomic: vi.fn() }));

vi.mock("node:fs/promises", () => ({
  readFile: readFileMock,
  readdir: readdirMock,
  open: openMock,
  writeFile: vi.fn(),
  mkdir: vi.fn(),
  stat: vi.fn(),
}));

import { writeFileAtomic } from "@/lib/server/storage/write-file-atomic";
import {
  createPartition,
  formatPartition,
  getDiskInventory,
  invalidateDiskList,
  mountPartition,
  repairStartupMounts,
  unmountPartition,
  wipeDisk,
} from "@/lib/server/modules/system/disk-service";

describe("disk-service safety validations", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    execFileMock.mockReset();
    readFileMock.mockReset();
    readFileMock.mockResolvedValue("");
    readdirMock.mockReset();
    readdirMock.mockResolvedValue([]);
  });

  describe("wipeDisk", () => {
    it("rejects invalid or dangerous device paths", async () => {
      await expect(wipeDisk("/dev/sda; rm -rf /")).rejects.toThrow("Invalid disk device path");
      await expect(wipeDisk("/dev/../etc/passwd")).rejects.toThrow("Invalid disk device path");
      await expect(wipeDisk("sda")).rejects.toThrow("Invalid disk device path");
      await expect(wipeDisk("/dev/sda1")).rejects.toThrow("Invalid disk device path");
    });

    it("rejects wiping a disk containing active mounts in /proc/mounts", async () => {
      readFileMock.mockResolvedValueOnce(
        "/dev/sdb1 /data ext4 rw,relatime 0 0\n" +
        "/dev/sda2 / ext4 rw,relatime 0 0\n"
      );

      await expect(wipeDisk("/dev/sdb")).rejects.toThrow("Cannot modify active mounted device");
    });

    it("rejects wiping a system disk mounted at /", async () => {
      readFileMock.mockResolvedValueOnce(
        "/dev/sda1 /boot/efi vfat rw 0 0\n" +
        "/dev/sda2 / ext4 rw,relatime 0 0\n"
      );

      await expect(wipeDisk("/dev/sda")).rejects.toThrow("Cannot modify system device containing critical mountpoint");
    });
  });

  describe("partitions that carry another volume", () => {
    // Ubuntu's root: / is mounted from an LVM volume, so /proc/mounts never names nvme0n1p3.
    beforeEach(() => {
      readFileMock.mockResolvedValue("/dev/mapper/ubuntu--vg-ubuntu--lv / ext4 rw 0 0\n");
      readdirMock.mockImplementation(async (dir: string) =>
        dir === "/sys/class/block/nvme0n1p3/holders" ? ["dm-0"] : [],
      );
    });

    it("refuses to format the LVM partition under /", async () => {
      await expect(formatPartition("/dev/nvme0n1p3", "ext4")).rejects.toThrow("it holds another volume (dm-0)");
      expect(execFileMock).not.toHaveBeenCalled();
    });

    it("refuses to mount it", async () => {
      await expect(mountPartition("/dev/nvme0n1p3", "/mnt/data")).rejects.toThrow("it holds another volume");
    });

    it("refuses swap", async () => {
      readdirMock.mockResolvedValue([]);
      readFileMock.mockImplementation(async (file: string) =>
        file === "/proc/swaps" ? "Filename Type Size Used Priority\n/dev/sdb2 partition 1 0 -2\n" : "",
      );
      await expect(formatPartition("/dev/sdb2", "ext4")).rejects.toThrow("in use as swap");
    });
  });

  describe("mountPartition", () => {
    it("rejects invalid partition device paths", async () => {
      await expect(mountPartition("/dev/sda", "/mnt/data"))
        .rejects.toThrow("Invalid partition device path");
      await expect(mountPartition("/dev/sda1; rm -rf /", "/mnt/data"))
        .rejects.toThrow("Invalid partition device path");
    });

    it("rejects mountpoints containing newlines or carriage returns", async () => {
      await expect(mountPartition("/dev/sdb1", "/mnt/data\n/dev/sdc1 /"))
        .rejects.toThrow("Mount point must be a safe, absolute path");
      await expect(mountPartition("/dev/sdb1", "/mnt/data\r\n"))
        .rejects.toThrow("Mount point must be a safe, absolute path");
      await expect(mountPartition("/dev/sdb1", "relative/path"))
        .rejects.toThrow("Mount point must be a safe, absolute path");
    });

    it("rejects dangerous system mountpoints", async () => {
      await expect(mountPartition("/dev/sdb1", "/"))
        .rejects.toThrow("Cannot mount partition over critical system directory: /");
      await expect(mountPartition("/dev/sdb1", "/etc"))
        .rejects.toThrow("Cannot mount partition over critical system directory: /etc");
    });

    it("only mounts inside /mnt, /media, /srv or /DATA", async () => {
      for (const mountPoint of ["/opt/data", "/etc/ssh", "/root/.ssh", "/usr/local/bin", "/mnt", "/DATA", "/mnt/../etc/x"]) {
        await expect(mountPartition("/dev/sdb1", mountPoint)).rejects.toThrow(/Mount point must be/);
      }
      expect(execFileMock).not.toHaveBeenCalled();
    });

    it("mounts inside an allowed folder, normalizing the path", async () => {
      execFileMock.mockImplementation((...args: unknown[]) => (args.at(-1) as (...a: unknown[]) => void)(null, "", ""));
      await mountPartition("/dev/sdb1", "/mnt//data/");
      expect(execFileMock).toHaveBeenCalledWith("mount", ["/dev/sdb1", "/mnt/data"], expect.any(Object), expect.any(Function));
    });
  });

  describe("mount at startup", () => {
    const ROOT = "/dev/mapper/ubuntu--vg-ubuntu--lv / ext4 defaults 0 1\n";
    const OLD = "/dev/sdc1\t/DATA/sdc1\tauto\tdefaults\t0\t2\n";
    const line = (device: string, folder: string) => `${device}\t${folder}\tauto\tdefaults,nofail\t0\t2\n`;
    const written = () => vi.mocked(writeFileAtomic).mock.calls.map(([file, text]) => [file, text]);
    let fstab = "";
    let mounts = "";
    let uuid = "";

    beforeEach(() => {
      fstab = ROOT + OLD;
      mounts = "";
      uuid = "1234-ABCD\n";
      execFileMock.mockImplementation((command: string, args: string[], ...rest: unknown[]) =>
        (rest.at(-1) as (...a: unknown[]) => void)(null, {
          stdout: command !== "blkid" ? "" : args.includes("TYPE") ? "ext4\n" : uuid,
          stderr: "",
        }),
      );
      readFileMock.mockImplementation(async (file: string) => (file === "/etc/fstab" ? fstab : file === "/proc/mounts" ? mounts : ""));
      vi.mocked(writeFileAtomic).mockClear();
    });

    it("moves a drive's startup mount to its new folder, by UUID and without blocking the boot", async () => {
      await mountPartition("/dev/sdc1", "/DATA/1TB", true);
      expect(written()).toEqual([["/etc/fstab", ROOT + line("UUID=1234-ABCD", "/DATA/1TB")]]);
    });

    it("finds its own line again when the drive has another letter", async () => {
      fstab = ROOT + line("UUID=1234-ABCD", "/DATA/old");
      await mountPartition("/dev/sdb1", "/DATA/1TB", true);
      expect(written()).toEqual([["/etc/fstab", ROOT + line("UUID=1234-ABCD", "/DATA/1TB")]]);
    });

    it("keeps the device name when the drive has no UUID", async () => {
      uuid = "";
      await mountPartition("/dev/sdc1", "/DATA/1TB", true);
      expect(written()).toEqual([["/etc/fstab", ROOT + line("/dev/sdc1", "/DATA/1TB")]]);
    });

    it("drops the old startup mount when the drive should no longer mount at startup", async () => {
      await mountPartition("/dev/sdc1", "/DATA/1TB", false);
      expect(written()).toEqual([["/etc/fstab", ROOT]]);
    });

    it("leaves fstab alone when the line is already right", async () => {
      fstab = ROOT + line("UUID=1234-ABCD", "/DATA/sdc1");
      await mountPartition("/dev/sdc1", "/DATA/sdc1", true);
      expect(written()).toEqual([]);
    });

    it("never replaces an fstab it could not read", async () => {
      readFileMock.mockImplementation(async (file: string) => {
        if (file === "/etc/fstab") throw Object.assign(new Error("I/O error"), { code: "EIO" });
        return "";
      });
      await expect(mountPartition("/dev/sdc1", "/DATA/1TB", true)).rejects.toThrow("I/O error");
      expect(written()).toEqual([]);
    });

    it("repairs the lines older versions wrote, and only those", async () => {
      const theirs = "/dev/sdd1 /mnt/theirs ext4 defaults 0 2\n/dev/mapper/vg-lv\t/mnt/lvm\tauto\tdefaults\t0\t2\n";
      fstab = ROOT + theirs + OLD + "/dev/sde1\t/DATA/away\tauto\tdefaults\t0\t2\n";
      mounts = "/dev/sdc1 /DATA/sdc1 ext4 rw 0 0\n";
      await repairStartupMounts();
      // sde1 is not mounted there now, so its letter is not trusted to name the drive.
      expect(written()).toEqual([["/etc/fstab", ROOT + theirs + line("UUID=1234-ABCD", "/DATA/sdc1") + line("/dev/sde1", "/DATA/away")]]);
    });
  });

  describe("mount at startup, exFAT", () => {
    const OPTIONS = "defaults,nofail,uid=1000,gid=1000,dmask=000,fmask=111";
    const plain = "UUID=1234-ABCD\t/DATA/usb\tauto\tdefaults,nofail\t0\t2\n";
    const writable = `UUID=1234-ABCD\t/DATA/usb\tauto\t${OPTIONS}\t0\t2\n`;
    let fstab = "";
    let mounts = "";
    let type = "";

    beforeEach(() => {
      fstab = "";
      mounts = "";
      type = "exfat\n";
      execFileMock.mockImplementation((command: string, args: string[], ...rest: unknown[]) =>
        (rest.at(-1) as (...a: unknown[]) => void)(null, {
          stdout: command !== "blkid" ? "" : args.includes("TYPE") ? type : "1234-ABCD\n",
          stderr: "",
        }),
      );
      readFileMock.mockImplementation(async (file: string) => (file === "/etc/fstab" ? fstab : file === "/proc/mounts" ? mounts : ""));
      vi.mocked(writeFileAtomic).mockClear();
    });
    const written = () => vi.mocked(writeFileAtomic).mock.calls.map(([, text]) => text);

    it("stays writable by apps after a reboot", async () => {
      await mountPartition("/dev/sdc1", "/DATA/usb", true);
      expect(written()).toEqual([writable]);
    });

    it("upgrades the line an earlier version wrote, once", async () => {
      fstab = plain;
      mounts = "/dev/sdc1 /DATA/usb exfat rw 0 0\n";
      await repairStartupMounts();
      expect(written()).toEqual([writable]);

      fstab = writable;
      await repairStartupMounts();
      expect(written()).toHaveLength(1);
    });

    it("leaves the line when the drive is away, another one is there, or it is ext4", async () => {
      fstab = plain;
      await repairStartupMounts();

      fstab = plain.replace("1234-ABCD", "9999-FFFF");
      mounts = "/dev/sdc1 /DATA/usb exfat rw 0 0\n";
      await repairStartupMounts();

      fstab = plain;
      type = "ext4\n";
      await repairStartupMounts();
      expect(written()).toEqual([]);
    });
  });

  describe("createPartition", () => {
    const parted = () => execFileMock.mock.calls.filter(([command]) => command === "parted").map(([, args]) => (args as string[]).join(" "));
    const disk = (signatures: string) =>
      execFileMock.mockImplementation((command: string, ...rest: unknown[]) =>
        (rest.at(-1) as (...a: unknown[]) => void)(null, { stdout: command === "wipefs" ? signatures : "", stderr: "" }),
      );

    it("keeps the partitions already on the disk", async () => {
      disk("gpt\ngpt\nPMBR\n");
      await createPartition("/dev/sdb", "100MiB", "100%");
      expect(parted()).toEqual(["--script --align optimal /dev/sdb mkpart primary 100MiB 100%"]);
    });

    it("gives a blank disk a table first", async () => {
      disk("");
      await createPartition("/dev/sdb", "1MiB", "100%");
      expect(parted()[0]).toBe("--script /dev/sdb mklabel gpt");
      expect(parted()).toHaveLength(2);
    });

    it("refuses a disk formatted whole, without a table", async () => {
      disk("ext4\n");
      await expect(createPartition("/dev/sdb", "1MiB", "100%")).rejects.toThrow("Wipe the disk first");
      expect(parted()).toEqual([]);
    });
  });

  describe("unmountPartition", () => {
    it("rejects unmounting root or system directories", async () => {
      await expect(unmountPartition("/")).rejects.toThrow("Cannot unmount critical system directory: /");
      await expect(unmountPartition("/boot")).rejects.toThrow("Cannot unmount critical system directory: /boot");
    });

    describe("a drive with a network share", () => {
      let mounts: string[] = [];
      let busy = "";
      const ran = (command: string) => execFileMock.mock.calls.filter(([name]) => name === command).map(([, args]) => (args as string[]).at(-1));

      beforeEach(() => {
        mounts = ["/dev/sda2 /", "/dev/sdb1 /DATA/My\\040Media", "/dev/sdc1 /DATA/other", "/dev/sdb1 /mnt/copy"];
        busy = "";
        readFileMock.mockImplementation(async (file: string) => (file === "/proc/mounts" ? mounts.map((line) => `${line} exfat rw 0 0`).join("\n") : ""));
        openMock.mockReset().mockResolvedValue({ close: async () => undefined });
        shares.pause.mockReset().mockResolvedValue(undefined);
        shares.restore.mockClear();
        execFileMock.mockImplementation((command: string, args: string[], ...rest: unknown[]) => {
          const done = rest.at(-1) as (...a: unknown[]) => void;
          const target = args.at(-1)!;
          if (command === "umount" && target === busy) return done(Object.assign(new Error("failed"), { code: 32, stderr: `umount: ${target}: target is busy.` }));
          if (command === "umount") mounts = mounts.filter((line) => line.split(" ")[1]!.replace("\\040", " ") !== target);
          done(null, { stdout: "", stderr: "" });
        });
      });

      it("takes its shares down, then every mount of it, and nothing else", async () => {
        await unmountPartition("/dev/sdb1");
        expect(shares.pause).toHaveBeenCalledWith(["/DATA/My Media", "/mnt/copy"]);
        expect(ran("umount")).toEqual(["/mnt/copy", "/DATA/My Media"]);
        expect(shares.restore).not.toHaveBeenCalled();
      });

      it("says it is in use, and puts the shares back, when a file is open", async () => {
        busy = "/DATA/My Media";
        await expect(unmountPartition("/dev/sdb1")).rejects.toThrow("still in use");
        expect(shares.restore).toHaveBeenCalled();
        expect(ran("mount")).toEqual([]);
      });

      it("mounts it back when an app still has it in its container", async () => {
        openMock.mockRejectedValue(Object.assign(new Error("busy"), { code: "EBUSY" }));
        await expect(unmountPartition("/dev/sdb1")).rejects.toThrow("still in use");
        expect(ran("mount")).toEqual(["/DATA/My Media"]);
        expect(shares.restore).toHaveBeenCalled();
      });

      it("touches nothing on the disk the system runs from", async () => {
        mounts.push("/dev/sda2 /DATA/Shared/Docs");
        await expect(unmountPartition("/dev/sda2")).rejects.toThrow("critical system directory");
        expect(shares.pause).not.toHaveBeenCalled();
        expect(ran("umount")).toEqual([]);
      });
    });
  });
});

describe("getDiskInventory", () => {
  const originalPlatform = process.platform;

  function setPlatform(platform: NodeJS.Platform) {
    Object.defineProperty(process, "platform", { value: platform, configurable: true });
  }

  beforeEach(() => {
    execFileMock.mockReset();
    invalidateDiskList();
    setPlatform("linux");
    vi.stubEnv("HOMEIO_CONTAINER", "");
  });

  afterEach(() => {
    setPlatform(originalPlatform);
    vi.unstubAllEnvs();
  });

  function lsblkReturns(blockdevices: unknown[]) {
    // promisify(execFile) resolves to { stdout, stderr }; the mock has no custom promisify.
    execFileMock.mockImplementation((...args: unknown[]) =>
      (args.at(-1) as (...a: unknown[]) => void)(null, { stdout: JSON.stringify({ blockdevices }), stderr: "" }),
    );
  }

  it("lists real disks and leaves out empty and in-memory devices", async () => {
    lsblkReturns([
      { name: "sda", size: 500_000_000_000, type: "disk", rm: false, rota: false, children: [] },
      { name: "nbd0", size: 0, type: "disk" },
      { name: "zram0", size: 1_000_000_000, type: "disk" },
      { name: "mmcblk0", size: 0, type: "disk" },
      { name: "loop3", size: 50_000_000, type: "loop" },
    ]);

    const inventory = await getDiskInventory();

    expect(inventory.disks.map((d) => d.name)).toEqual(["sda"]);
    expect(inventory.unavailableReason).toBeNull();
    expect(inventory.readOnly).toBe(false);
  });

  it("reuses the disk list between polls, and reads it again after a disk command", async () => {
    lsblkReturns([{ name: "sda", type: "disk", size: 500_000_000_000, children: [] }]);

    await getDiskInventory();
    await getDiskInventory();
    expect(execFileMock).toHaveBeenCalledTimes(1);

    await unmountPartition("/dev/sda1").catch(() => {});
    await getDiskInventory();
    const lsblkCalls = execFileMock.mock.calls.filter(([command]) => command === "lsblk");
    expect(lsblkCalls).toHaveLength(2);
  });

  it("says lsblk is missing instead of reporting no disks", async () => {
    execFileMock.mockImplementation((...args: unknown[]) =>
      (args.at(-1) as (...a: unknown[]) => void)(Object.assign(new Error("spawn lsblk ENOENT"), { code: "ENOENT" })),
    );

    const host = await getDiskInventory();
    expect(host.disks).toEqual([]);
    expect(host.unavailableReason).toContain("apt install util-linux");

    vi.stubEnv("HOMEIO_CONTAINER", "true");
    const container = await getDiskInventory();
    expect(container.unavailableReason).toContain("missing from this container image");
    expect(container.readOnly).toBe(true);
  });

  it("explains that disk management needs Linux", async () => {
    setPlatform("darwin");
    execFileMock.mockImplementation((...args: unknown[]) =>
      (args.at(-1) as (...a: unknown[]) => void)(Object.assign(new Error("spawn lsblk ENOENT"), { code: "ENOENT" })),
    );

    const inventory = await getDiskInventory();
    expect(inventory.unavailableReason).toBe("Disk management needs a Linux server.");
  });
});

describe("getDiskInventory on Ubuntu's LVM layout", () => {
  beforeEach(() => {
    execFileMock.mockReset();
    invalidateDiskList();
    Object.defineProperty(process, "platform", { value: "linux", configurable: true });
    vi.stubEnv("HOMEIO_CONTAINER", "");
  });

  afterEach(() => vi.unstubAllEnvs());

  it("lists the logical volume mounted at / under its partition", async () => {
    const lv = { name: "ubuntu--vg-ubuntu--lv", type: "lvm", size: 100e9, fstype: "ext4", mountpoint: "/" };
    execFileMock.mockImplementation((...args: unknown[]) =>
      (args.at(-1) as (...a: unknown[]) => void)(null, {
        stdout: JSON.stringify({
          blockdevices: [{
            name: "nvme0n1", type: "disk", size: 512e9, tran: "nvme", children: [
              { name: "nvme0n1p1", type: "part", size: 1e9, mountpoint: "/boot/efi" },
              { name: "nvme0n1p2", type: "part", size: 2e9, mountpoint: "/boot" },
              { name: "nvme0n1p3", type: "part", size: 509e9, fstype: "LVM2_member", children: [lv] },
            ],
          }],
        }),
        stderr: "",
      }),
    );

    const [disk] = (await getDiskInventory()).disks;
    expect(disk!.partitions.map((p) => p.mountpoint)).toEqual(["/boot/efi", "/boot", null, "/"]);
    expect(disk!.partitions.map((p) => p.parent)).toEqual([null, null, null, "nvme0n1p3"]);
  });

  it("shows / for a partition that also has bind mounts", async () => {
    execFileMock.mockImplementation((...args: unknown[]) =>
      (args.at(-1) as (...a: unknown[]) => void)(null, {
        stdout: JSON.stringify({
          blockdevices: [{
            name: "vdb", type: "disk", size: 64e9, children: [
              { name: "vdb1", type: "part", size: 64e9, mountpoint: "/mnt/machines/x", mountpoints: ["/mnt/machines/x", "/opt/data", "/"] },
            ],
          }],
        }),
        stderr: "",
      }),
    );

    const [disk] = (await getDiskInventory()).disks;
    expect(disk!.partitions[0]!.mountpoint).toBe("/");
  });
});
