"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Loader2 } from "@/components/icons/platform-icons";
import type { UsbDrive } from "@/lib/shared/contracts/usb";

// The drive card of "USB drives" on the canvas, above the drive's folders:
// what it is, and Eject. The canvas's Import photos / Back up / Format tiles
// wait for their backends.

export function describeUsbDrive(drive: UsbDrive) {
  const fileSystem = drive.partitions.find((partition) => partition.fstype)?.fstype;
  const model = [drive.vendor, drive.model].filter(Boolean).join(" ").trim();
  return [drive.size, fileSystem?.toUpperCase(), model].filter(Boolean).join(" · ");
}

export function UsbDriveCard({
  drive,
  ejecting,
  onEject,
}: {
  drive: UsbDrive;
  ejecting: boolean;
  onEject: () => void;
}) {
  return (
    <div className="mx-[22px] mt-3 flex shrink-0 items-center gap-[18px] rounded-[22px] bg-surface p-5 shadow-[var(--shadow-hairline)]">
      <HomeioIcon name="usb-drive" size={72} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate text-[17px] font-extrabold">{describeUsbDrive(drive)}</span>
        <span className="truncate text-[13px] font-semibold text-fg-2">
          {drive.mountpoint ? `Open on this server · ${drive.device}` : `Not open · ${drive.device}`}
        </span>
      </span>
      <button
        type="button"
        onClick={onEject}
        disabled={ejecting}
        className="flex h-11 shrink-0 items-center gap-2 rounded-full bg-surface-2 px-[18px] text-[15px] font-bold transition-colors hover:bg-surface-3 disabled:opacity-60"
      >
        {ejecting ? <Loader2 className="size-4 animate-spin" /> : null}
        Eject
      </button>
    </div>
  );
}
