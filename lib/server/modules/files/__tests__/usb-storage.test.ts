import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("node:fs/promises", () => ({ mkdir: vi.fn(async () => undefined), access: vi.fn() }));
vi.mock("@/lib/server/env", () => ({ serverEnv: { FILES_ROOT: "/DATA" } }));
vi.mock("@/lib/server/modules/files/usb-emitter", () => ({ emitUsbEvent: vi.fn() }));
vi.mock("@/lib/server/platform/storage", () => ({ listBlockDevices: vi.fn(), mount: vi.fn(), unmount: vi.fn(), powerOff: vi.fn() }));

vi.mock("@/lib/server/modules/system/disk-service", () => ({ unmountPartition: vi.fn(), resumeShares: vi.fn() }));

import { unmountPartition } from "@/lib/server/modules/system/disk-service";
import { emitUsbEvent } from "@/lib/server/modules/files/usb-emitter";
import { ejectUsbDrive, listUsbDrives, mountUsbDrive } from "@/lib/server/modules/files/usb-storage";
import * as storage from "@/lib/server/platform/storage";

const disk = (name: string, uuid: string, mountpoint: string | null, model = "ST2000VN004") => ({
  name, vendor: "USB 3.1 ", model, size: "2000398934016", type: "disk", tran: "usb",
  children: [{ name: `${name}1`, type: "part", fstype: "exfat", label: null, uuid, mountpoint }],
});
const plug = (...blockdevices: unknown[]) => vi.mocked(storage.listBlockDevices).mockResolvedValue(JSON.stringify({ blockdevices }));
const folderMounted = () => vi.mocked(storage.mount).mock.calls.at(-1)?.[1];

beforeEach(() => vi.mocked(storage.mount).mockReset());

describe("where Files shows a USB drive", () => {
  it.each([
    ["/DATA/Media_2Tb", "Media_2Tb"],
    ["/DATA/Removable/USB_3_1_ST2000VN004", "Removable/USB_3_1_ST2000VN004"],
    ["/DATA", ""],
    ["/mnt/media", null],
    ["/DATA2/media", null],
    [null, null],
  ])("mounted at %s, it is %s", async (mountpoint, path) => {
    plug(disk("sdb", "1234-ABCD", mountpoint));
    expect((await listUsbDrives())[0]!.path).toBe(path);
  });
});

describe("a USB drive mounted in several places", () => {
  const mounted = (...mountpoints: string[]) => {
    const drive = disk("sdb", "1234-ABCD", mountpoints[0]!);
    plug({ ...drive, children: [{ ...drive.children[0], mountpoints }] });
  };

  it.each(["/DATA/.Shared/Data_2Tb", "/DATA/Shared/Data_2Tb"])("is its own folder, not the network share made of it (%s)", async (share) => {
    // lsblk names the newest first.
    mounted(share, "/DATA/Data_2Tb");
    expect((await listUsbDrives())[0]).toMatchObject({ path: "Data_2Tb", mountpoint: "/DATA/Data_2Tb" });
  });

  it("is the folder Files can open", async () => {
    mounted("/mnt/media", "/DATA/Media_2Tb");
    expect((await listUsbDrives())[0]!.path).toBe("Media_2Tb");
  });

  it("is still found where lsblk has no MOUNTPOINTS column", async () => {
    plug(disk("sdb", "1234-ABCD", "/DATA/Media_2Tb"));
    vi.mocked(storage.listBlockDevices).mockRejectedValueOnce(new Error("lsblk: unknown column: MOUNTPOINTS"));
    expect((await listUsbDrives())[0]!.path).toBe("Media_2Tb");
  });
});

describe("mounting a USB drive from Files", () => {
  it("names the folder after the model", async () => {
    plug(disk("sdb", "1234-ABCD", null));
    await mountUsbDrive("1234-ABCD");
    expect(folderMounted()).toBe("/DATA/Removable/USB_3_1_ST2000VN004");
  });

  it("gives two drives of the same model a folder each, the same whichever comes first", async () => {
    // Formatted together, exFAT serials differ only at the end.
    plug(disk("sdb", "1234-ABCD", null), disk("sdc", "1234-ABCE", null));
    await mountUsbDrive("1234-ABCD");
    expect(folderMounted()).toBe("/DATA/Removable/USB_3_1_ST2000VN004_1234ABCD");
    await mountUsbDrive("1234-ABCE");
    expect(folderMounted()).toBe("/DATA/Removable/USB_3_1_ST2000VN004_1234ABCE");
  });

  it("tells apart two long names that are only the same once cut", async () => {
    const long = "A_very_long_model_name_for_a_drive";
    plug(disk("sdb", "1234-ABCD", null, `${long}_1`), disk("sdc", "9999-0000", null, `${long}_2`));
    await mountUsbDrive("9999-0000");
    expect(folderMounted()).toMatch(/_99990000$/);
  });
});

describe("ejecting a USB drive", () => {
  const two = () => {
    const drive = disk("sdb", "1234-ABCD", "/DATA/Media_2Tb");
    plug({ ...drive, children: [...drive.children, { ...drive.children[0], name: "sdb2", uuid: "5678-0000", mountpoint: "/DATA/More" }] });
  };
  beforeEach(() => {
    vi.mocked(unmountPartition).mockReset();
    vi.mocked(storage.powerOff).mockReset();
    vi.mocked(emitUsbEvent).mockReset();
  });

  it("unmounts every partition, then powers it off", async () => {
    two();
    await ejectUsbDrive("1234-ABCD");
    expect(vi.mocked(unmountPartition).mock.calls).toEqual([["/dev/sdb1"], ["/dev/sdb2"]]);
    expect(storage.powerOff).toHaveBeenCalledWith("/dev/sdb");
  });

  it("never says it can be unplugged while it is in use", async () => {
    two();
    vi.mocked(unmountPartition).mockRejectedValue(new Error("This drive is still in use."));
    await expect(ejectUsbDrive("1234-ABCD")).rejects.toThrow("still in use");
    expect(storage.powerOff).not.toHaveBeenCalled();
    expect(emitUsbEvent).not.toHaveBeenCalled();
  });
});
