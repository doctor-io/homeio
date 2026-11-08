"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Loader2 } from "@/components/icons/platform-icons";
import type { PhotoImportStatus, UsbDrive } from "@/lib/shared/contracts/usb";
import { usePhotoImport } from "@/modules/files/hooks/usePhotoImport";

// The drive card of "USB drives" on the canvas, above the drive's folders:
// what it is, Eject, then the Import photos / Back up / Format tiles.

export function describeUsbDrive(drive: UsbDrive) {
  const fileSystem = drive.partitions.find((partition) => partition.fstype)?.fstype;
  const model = [drive.vendor, drive.model].filter(Boolean).join(" ").trim();
  return [drive.size, fileSystem?.toUpperCase(), model].filter(Boolean).join(" · ");
}

function importDetail(status: PhotoImportStatus | undefined, failed: boolean) {
  if (failed) return "Couldn’t read the drive";
  if (!status) return "Looking for photos…";
  if (status.state === "running") return `Copying ${status.copied.toLocaleString()} of ${status.found.toLocaleString()}…`;
  if (status.state === "failed") return status.error ?? "The import stopped";
  if (status.found > 0) return `${status.found.toLocaleString()} new to ${status.target}`;
  return status.state === "done" ? `${status.copied.toLocaleString()} imported, nothing new left` : "Nothing new to import";
}

const TILE =
  "flex flex-col items-start gap-2.5 rounded-[22px] bg-surface p-[18px] text-left shadow-[var(--shadow-hairline)] transition-colors hover:bg-hover disabled:opacity-60";

function Tile({ tint, glyph, title, detail, disabled, onClick }: { tint: string; glyph: string; title: string; detail: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} className={TILE}>
      <span className="flex size-10 items-center justify-center rounded-[13px] text-white" style={{ background: tint }}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d={glyph} />
        </svg>
      </span>
      <span className="text-base font-extrabold">{title}</span>
      <span className="-mt-1.5 text-[13px] font-medium text-fg-2">{detail}</span>
    </button>
  );
}

export function UsbDriveCard({
  drive,
  drivePath,
  ejecting,
  onEject,
  onBackUp,
  onFormat,
}: {
  drive: UsbDrive;
  /** Where Files shows it, Removable/<drive>. */
  drivePath: string;
  ejecting: boolean;
  onEject: () => void;
  onBackUp: () => void;
  /** Null when the drive isn't in the disks list (nothing to format from here). */
  onFormat: (() => void) | null;
}) {
  const photos = usePhotoImport(drivePath);
  const importing = photos.status?.state === "running" || photos.starting;
  return (
    <div className="mx-[22px] mt-3 flex shrink-0 flex-col gap-2.5">
    <div className="flex items-center gap-[18px] rounded-[22px] bg-surface p-5 shadow-[var(--shadow-hairline)]">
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
    <div className="grid grid-cols-1 gap-2.5 @2xl:grid-cols-3">
      <Tile
        tint="#1A66E0"
        glyph="M12 4v12M6 10l6 6 6-6M4 20h16"
        title="Import photos"
        detail={importDetail(photos.status, Boolean(photos.error))}
        disabled={importing || !photos.status?.found}
        onClick={photos.start}
      />
      <Tile tint="#16A34A" glyph="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z" title="Back up this drive" detail="Copy everything to Backups" onClick={onBackUp} />
      <Tile
        tint="#C62A2F"
        glyph="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"
        title="Format"
        detail="Erase and prepare for Homeio"
        disabled={!onFormat}
        onClick={() => onFormat?.()}
      />
    </div>
    </div>
  );
}
