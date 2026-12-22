export type UsbPartition = {
  name: string;
  fstype: string | null;
  label: string | null;
  uuid: string | null;
  size: string;
  mountpoint: string | null;
};

export type UsbDrive = {
  id: string;
  device: string;
  vendor: string | null;
  model: string | null;
  size: string;
  partitions: UsbPartition[];
  isMounted: boolean;
  mountpoint: string | null;
  /** Its folder in Files ("" is the top one). Null when it isn't mounted, or is mounted where Files can't go. */
  path: string | null;
  label: string;
};

export type UsbDrivesResponse = {
  drives: UsbDrive[];
};

export type UsbSseEvent =
  | { type: "usb.connected"; drive: UsbDrive }
  | { type: "usb.disconnected"; driveId: string }
  | { type: "usb.mounted"; drive: UsbDrive }
  | { type: "usb.unmounted"; driveId: string };

/** "Import photos" on a USB drive: what is new, and how far a running import got. */
export type PhotoImportStatus = {
  state: "idle" | "running" | "done" | "failed";
  /** New photos and videos (for a running import, the ones it is copying). */
  found: number;
  bytes: number;
  /** "Pictures/2026", or "Pictures" when they span several years. */
  target: string;
  copied: number;
  error: string | null;
};
