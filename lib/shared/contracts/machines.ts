/** Systems the New machine dialog offers. */
export type MachineOs = "ubuntu" | "debian" | "windows" | "haos" | "android" | "other";

export type MachineState = "running" | "off" | "paused" | "creating" | "failed";

/** "lan": its own address on the network (macvtap). "nat": behind this server. */
export type MachineNetwork = "lan" | "nat";

export type UsbDevice = {
  /** "10c4:ea60", the id libvirt matches on. */
  id: string;
  name: string;
  meta: string;
  /** Set when Files uses it (a mounted drive): it cannot be given away. */
  busy: string | null;
};

export type MachineUsb = UsbDevice & { plugged: boolean };

export type Machine = {
  /** The libvirt domain name. */
  id: string;
  name: string;
  os: MachineOs;
  state: MachineState;
  cpus: number;
  memoryMb: number;
  diskGb: number;
  autostart: boolean;
  network: MachineNetwork;
  mac: string | null;
  address: string | null;
  usb: MachineUsb[];
  /** 0–100, since the previous list. */
  cpuPct: number;
  memPct: number;
  uptimeSec: number | null;
  /** While it is being created: what is happening and how far. */
  progress: { label: string; pct: number | null } | null;
  error: string | null;
};

export type MachinesHost = {
  available: boolean;
  /** Why machines cannot run: no /dev/kvm, Homeio in Docker, or the tools are missing. */
  reason: "nokvm" | "docker" | "tools" | null;
  arch: "x86_64" | "aarch64";
  cpus: number;
  memoryMb: number;
  givenMemoryMb: number;
  diskFreeGb: number;
  machinesDiskGb: number;
  /** Null when the server is wired; a reason when "its own address" cannot work. */
  lanBlocked: string | null;
};

export type NewMachine = {
  name: string;
  os: MachineOs;
  cpus: number;
  memoryMb: number;
  diskGb: number;
  autostart: boolean;
  network: MachineNetwork;
  usb: string[];
  /** For Windows and Other: an ISO file, relative to the Files root. */
  iso?: string;
};

export type MachineChanges = Partial<Pick<NewMachine, "cpus" | "memoryMb" | "diskGb" | "autostart" | "network" | "usb">>;

export type MachineAction = "start" | "shutdown" | "restart" | "force-off";
