import type { AppConditionSummary } from "@/lib/shared/app-condition";

export type ContainerStats = {
  id: string;
  name: string;
  state: string;
  cpuPercent: number;
  memoryUsed: number;
  memoryLimit: number;
  memoryPercent: number;
  networkRx: number;
  networkTx: number;
  blockRead: number;
  blockWrite: number;
  /** Docker's human status line, e.g. "Up 3 days" or "Exited (1) 2 minutes ago". */
  status?: string;
  /** Host ports this container publishes, without duplicates (IPv4 and IPv6 bindings count once). */
  publishedPorts?: { port: number; protocol: string }[];
};

/** Shape returned by both the REST endpoint and the SSE "stats.updated" event. */
export type DockerStatsPayload = {
  containers: ContainerStats[];
  /** false when the Docker daemon socket is unreachable. */
  daemonAvailable: boolean;
};

export type DockerStatsResponse = {
  data: DockerStatsPayload;
};

export type DockerStatsStreamEvent = {
  type: "stats.updated" | "heartbeat";
  data: DockerStatsPayload | { timestamp: string };
};

/** Engine-level metadata returned by GET /api/v1/docker/info */
export type DockerInfo = {
  engineVersion: string;
  composeVersion: string;
  storageDriver: string;
  cgroupDriver: string;
  images: number;
};

export type DockerInfoResponse = {
  data: DockerInfo;
};

/** A container running on this host that Homeio did not deploy. */
export type UnmanagedContainer = {
  id: string;
  name: string;
  image: string;
  /** Docker's own state: running, exited, paused, restarting, ... */
  state: string;
  /** Docker's human status line, e.g. "Up 3 days". */
  status: string;
  /** What the container is doing, read from state and status line. */
  condition: AppConditionSummary;
  composeProject: string | null;
  /** Name the operator gave it in Homeio; the Docker name when null. */
  displayName: string | null;
  /** Icon the operator picked; the default container icon when null. */
  iconUrl: string | null;
  /** Link "Open Dashboard" goes to; the published port is used when null. */
  dashboardUrl: string | null;
  /** Lowest host TCP port it publishes, the likely web UI; null when none. */
  webUiPort: number | null;
  /** Homeio's own container or its database (Docker install): never stopped from here. */
  isHomeio: boolean;
};

export type ContainerMount = {
  kind: "volume" | "bind";
  /** Volume name, or host path for a bind mount. */
  source: string;
  target: string;
  readOnly: boolean;
  /** Volume size from Docker; null for bind mounts and when Docker doesn't know. */
  sizeBytes: number | null;
};

/** How a container Homeio did not deploy runs, for the takeover and remove dialogs. */
export type UnmanagedContainerDetails = {
  name: string;
  image: string;
  imageSizeBytes: number | null;
  /** Another container runs the same image. */
  imageUsedElsewhere: boolean;
  /** "9443 → 9443", host port first. */
  ports: string[];
  mounts: ContainerMount[];
  /** Restart policy; null for "no". */
  restart: string | null;
  /** Environment values set on top of the image's own. */
  envCount: number;
  /** Folder of the compose file that started it, when compose did. */
  composeWorkingDir: string | null;
  /** Containers of the same compose project, this one first; just this one when none. */
  projectContainers: string[];
};

export type RemoveContainerResult = {
  /** Volumes Docker refused to delete, usually because another container uses them. */
  keptVolumes: string[];
  imageKept: boolean;
};

/** What an operator can change about a container Homeio did not deploy. */
export type ContainerCustomization = {
  displayName: string | null;
  iconUrl: string | null;
  dashboardUrl: string | null;
};
