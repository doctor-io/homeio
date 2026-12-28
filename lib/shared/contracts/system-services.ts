export const SERVICE_ACTIONS = ["start", "stop", "restart"] as const;
export type ServiceAction = (typeof SERVICE_ACTIONS)[number];

export type HostService = {
  unit: string;
  description: string;
  loadState: string;
  activeState: string;
  subState: string;
  startup: string | null;
  /** Configured for inspection only unless the server administrator opts in. */
  management: "read-only" | "permitted";
};

export type HostServicesSnapshot = {
  status: "available" | "partial" | "unavailable";
  reason: "demo" | "container" | "unsupported" | "systemd_unavailable" | "incomplete" | null;
  services: HostService[];
  checkedAt: string;
};

export type HostServiceDetail = HostService & {
  mainPid: number | null;
  activeSince: string | null;
  allowedActions: ServiceAction[];
};

export type HostServiceLogs = {
  status: "available" | "partial" | "unavailable";
  entries: { timestamp: string | null; message: string }[];
  limit: number;
};

export type HostServiceActionRequest = {
  unit: string;
  action: ServiceAction;
  confirmed: true;
};
