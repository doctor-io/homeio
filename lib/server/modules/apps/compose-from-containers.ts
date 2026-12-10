import { dump } from "js-yaml";

// Only the fields of Docker's inspect answers that end up in a compose file.
export type InspectedContainer = {
  Id?: string;
  Name: string;
  Config: {
    Image: string;
    Env?: string[] | null;
    Cmd?: string[] | null;
    Entrypoint?: string[] | null;
    User?: string;
    WorkingDir?: string;
    Hostname?: string;
    MacAddress?: string;
    Labels?: Record<string, string> | null;
    Healthcheck?: HealthcheckConfig | null;
  };
  HostConfig: {
    NetworkMode?: string;
    RestartPolicy?: { Name?: string };
    PortBindings?: Record<string, { HostIp?: string; HostPort?: string }[] | null> | null;
    Privileged?: boolean;
    CapAdd?: string[] | null;
    CapDrop?: string[] | null;
    SecurityOpt?: string[] | null;
    Devices?: { PathOnHost: string; PathInContainer: string }[] | null;
    DeviceRequests?: { Driver?: string; Count?: number; DeviceIDs?: string[] | null; Capabilities?: string[][] | null }[] | null;
    ExtraHosts?: string[] | null;
    ShmSize?: number;
    Sysctls?: Record<string, string> | null;
    Tmpfs?: Record<string, string> | null;
    Dns?: string[] | null;
    Ulimits?: { Name: string; Soft: number; Hard: number }[] | null;
  };
  Mounts?: { Type: string; Name?: string; Source: string; Destination: string; RW: boolean }[] | null;
  NetworkSettings?: { Networks?: Record<string, { IPAMConfig?: { IPv4Address?: string; IPv6Address?: string } | null } | null> | null };
};

type HealthcheckConfig = { Test?: string[]; Interval?: number; Timeout?: number; Retries?: number; StartPeriod?: number };

export type InspectedImage = {
  Config?: Partial<Pick<InspectedContainer["Config"], "Env" | "Cmd" | "Entrypoint" | "User" | "WorkingDir" | "Labels" | "Healthcheck">>;
};

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// Compose would read a $ in a value as a variable.
const literal = (value: string) => value.replaceAll("$", "$$$$");
const seconds = (nanos?: number) => (nanos ? `${nanos / 1e9}s` : undefined);

// Docker's default shm size; anything else was asked for.
const DEFAULT_SHM = 64 * 1024 * 1024;

/** Host settings `docker run` flags set that the app may rely on: GPUs, shared memory, kernel and DNS options. */
function hostSettings({ Id, Config, HostConfig }: InspectedContainer) {
  const settings: Record<string, unknown> = {};
  // Docker names a container's host after the start of its id unless told otherwise.
  if (Config.Hostname && !(Id ?? "").startsWith(Config.Hostname)) settings.hostname = Config.Hostname;
  if (Config.MacAddress) settings.mac_address = Config.MacAddress;
  if (HostConfig.ShmSize && HostConfig.ShmSize !== DEFAULT_SHM) settings.shm_size = HostConfig.ShmSize;
  if (HostConfig.CapDrop?.length) settings.cap_drop = HostConfig.CapDrop;
  if (HostConfig.SecurityOpt?.length) settings.security_opt = HostConfig.SecurityOpt;
  if (Object.keys(HostConfig.Sysctls ?? {}).length) settings.sysctls = HostConfig.Sysctls;
  const tmpfs = Object.entries(HostConfig.Tmpfs ?? {}).map(([target, options]) => (options ? `${target}:${options}` : target));
  if (tmpfs.length) settings.tmpfs = tmpfs;
  if (HostConfig.Dns?.length) settings.dns = HostConfig.Dns;
  if (HostConfig.Ulimits?.length) {
    settings.ulimits = Object.fromEntries(HostConfig.Ulimits.map(({ Name, Soft, Hard }) => [Name, { soft: Soft, hard: Hard }]));
  }
  const devices = gpuDevices(HostConfig.DeviceRequests);
  if (devices.length) settings.deploy = { resources: { reservations: { devices } } };
  return settings;
}

/** `--gpus` requests as compose device reservations. */
function gpuDevices(requests: InspectedContainer["HostConfig"]["DeviceRequests"]) {
  return (requests ?? []).map(({ Driver, Count, DeviceIDs, Capabilities }) => ({
    ...(Driver ? { driver: Driver } : {}),
    ...(DeviceIDs?.length ? { device_ids: DeviceIDs } : { count: Count === -1 ? "all" : (Count ?? 1) }),
    capabilities: Capabilities?.flat() ?? ["gpu"],
  }));
}

/** A service's networks; the map form when one of them holds a fixed address. */
function networksOf(project: string, networks: NonNullable<InspectedContainer["NetworkSettings"]>["Networks"]) {
  const entries = Object.entries(networks ?? {}).map(([name, endpoint]) => {
    const key = name.startsWith(`${project}_`) ? name.slice(project.length + 1) : name;
    const ipam = endpoint?.IPAMConfig;
    const fixed = { ...(ipam?.IPv4Address ? { ipv4_address: ipam.IPv4Address } : {}), ...(ipam?.IPv6Address ? { ipv6_address: ipam.IPv6Address } : {}) };
    return [key, fixed] as const;
  });
  if (entries.some(([, fixed]) => Object.keys(fixed).length)) return Object.fromEntries(entries.map(([key, fixed]) => [key, Object.keys(fixed).length ? fixed : null]));
  return entries.some(([key]) => key !== "default") ? entries.map(([key]) => key) : undefined;
}

/** The environment values a container sets on top of its image's own. */
export function extraEnv(container: Pick<InspectedContainer, "Config">, image: InspectedImage): string[] {
  const imageEnv = new Set(image.Config?.Env ?? []);
  return (container.Config.Env ?? []).filter((entry) => !imageEnv.has(entry));
}

function serviceOf(project: string, inspected: InspectedContainer, image: InspectedImage, webPort?: number) {
  const { Config, HostConfig, Mounts, Name, NetworkSettings } = inspected;
  const defaults = image.Config ?? {};
  const service: Record<string, unknown> = { image: Config.Image, container_name: Name.replace(/^\//, ""), ...hostSettings(inspected) };

  const restart = HostConfig.RestartPolicy?.Name;
  if (restart && restart !== "no") service.restart = restart;
  if (!same(Config.Entrypoint, defaults.Entrypoint)) service.entrypoint = Config.Entrypoint?.map(literal) ?? [];
  if (!same(Config.Cmd, defaults.Cmd)) service.command = Config.Cmd?.map(literal) ?? [];
  if (Config.User && Config.User !== defaults.User) service.user = Config.User;
  if (Config.WorkingDir && Config.WorkingDir !== defaults.WorkingDir) service.working_dir = Config.WorkingDir;
  if (HostConfig.Privileged) service.privileged = true;
  if (HostConfig.CapAdd?.length) service.cap_add = HostConfig.CapAdd;
  if (HostConfig.ExtraHosts?.length) service.extra_hosts = HostConfig.ExtraHosts;
  if (HostConfig.Devices?.length) service.devices = HostConfig.Devices.map((d) => `${d.PathOnHost}:${d.PathInContainer}`);

  const env = extraEnv({ Config }, image).map(literal);
  if (env.length) service.environment = env;

  const labels = Object.entries(Config.Labels ?? {}).filter(([key, value]) => !key.startsWith("com.docker.compose.") && defaults.Labels?.[key] !== value);
  if (labels.length) service.labels = Object.fromEntries(labels.map(([key, value]) => [key, literal(value)]));

  // "db:service_healthy:false,cache:service_started:false"
  const dependsOn = (Config.Labels?.["com.docker.compose.depends_on"] ?? "").split(",").filter(Boolean).map((entry) => entry.split(":"));
  if (dependsOn.length) service.depends_on = Object.fromEntries(dependsOn.map(([name, condition]) => [name, { condition: condition || "service_started" }]));

  const health = Config.Healthcheck;
  if (health?.Test?.length && !same(health, defaults.Healthcheck)) {
    service.healthcheck =
      health.Test[0] === "NONE"
        ? { disable: true }
        : { test: health.Test.map(literal), interval: seconds(health.Interval), timeout: seconds(health.Timeout), retries: health.Retries || undefined, start_period: seconds(health.StartPeriod) };
  }

  const mode = HostConfig.NetworkMode ?? "";
  if (mode === "host" || mode === "none" || mode.startsWith("container:")) {
    service.network_mode = mode;
  } else {
    const ports = Object.entries(HostConfig.PortBindings ?? {}).flatMap(([port, bindings]) =>
      (bindings ?? []).map(({ HostIp, HostPort }) => {
        const target = port.replace(/\/tcp$/, "");
        const ip = HostIp && HostIp !== "0.0.0.0" && HostIp !== "::" ? `${HostIp}:` : "";
        return HostPort ? `${ip}${HostPort}:${target}` : target;
      }),
    );
    // Homeio's web port override edits the first published line: put the web port's there.
    const isWeb = (line: string) => webPort !== undefined && line.replace(/^.*?(\d+):[^:]+$/, "$1") === String(webPort);
    if (ports.length) service.ports = [...new Set(ports)].sort((a, b) => Number(isWeb(b)) - Number(isWeb(a)));

    if (mode === "bridge") {
      service.network_mode = "bridge";
    } else {
      const networks = networksOf(project, NetworkSettings?.Networks);
      if (networks) service.networks = networks;
    }
  }

  const volumes = (Mounts ?? []).flatMap((mount) => {
    const source = mount.Type === "bind" ? mount.Source : mount.Type === "volume" ? mount.Name : null;
    return source ? [`${source}:${mount.Destination}${mount.RW ? "" : ":ro"}`] : [];
  });
  if (volumes.length) service.volumes = volumes;

  return service;
}

/**
 * A compose file for containers that are already running, for an app whose own
 * file is gone. Existing volumes and outside networks are referenced as
 * external, so the next `up` reuses them instead of starting empty.
 */
export function composeFromContainers(
  project: string,
  containers: { container: InspectedContainer; image: InspectedImage }[],
  options?: { webPort?: number },
) {
  const services: Record<string, unknown> = {};
  const volumes: Record<string, unknown> = {};
  const networks: Record<string, unknown> = {};

  for (const { container, image } of containers) {
    const key = container.Config.Labels?.["com.docker.compose.service"] ?? container.Name.replace(/^\//, "");
    services[key] = serviceOf(project, container, image, options?.webPort);

    for (const mount of container.Mounts ?? []) {
      if (mount.Type === "volume" && mount.Name) volumes[mount.Name] = { external: true };
    }
    for (const name of Object.keys(container.NetworkSettings?.Networks ?? {})) {
      if (name === `${project}_default` || ["bridge", "host", "none"].includes(name)) continue;
      if (name.startsWith(`${project}_`)) networks[name.slice(project.length + 1)] = {};
      else networks[name] = { external: true };
    }
  }

  return dump(
    {
      name: project,
      services,
      ...(Object.keys(volumes).length ? { volumes } : {}),
      ...(Object.keys(networks).length ? { networks } : {}),
    },
    { lineWidth: -1, noRefs: true },
  );
}
