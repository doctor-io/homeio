import { dump } from "js-yaml";

// Only the fields of Docker's inspect answers that end up in a compose file.
export type InspectedContainer = {
  Name: string;
  Config: {
    Image: string;
    Env?: string[] | null;
    Cmd?: string[] | null;
    Entrypoint?: string[] | null;
    User?: string;
    WorkingDir?: string;
    Labels?: Record<string, string> | null;
    Healthcheck?: HealthcheckConfig | null;
  };
  HostConfig: {
    NetworkMode?: string;
    RestartPolicy?: { Name?: string };
    PortBindings?: Record<string, { HostIp?: string; HostPort?: string }[] | null> | null;
    Privileged?: boolean;
    CapAdd?: string[] | null;
    Devices?: { PathOnHost: string; PathInContainer: string }[] | null;
    ExtraHosts?: string[] | null;
  };
  Mounts?: { Type: string; Name?: string; Source: string; Destination: string; RW: boolean }[] | null;
  NetworkSettings?: { Networks?: Record<string, unknown> | null };
};

type HealthcheckConfig = { Test?: string[]; Interval?: number; Timeout?: number; Retries?: number; StartPeriod?: number };

export type InspectedImage = {
  Config?: Partial<Pick<InspectedContainer["Config"], "Env" | "Cmd" | "Entrypoint" | "User" | "WorkingDir" | "Labels" | "Healthcheck">>;
};

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// Compose would read a $ in a value as a variable.
const literal = (value: string) => value.replaceAll("$", "$$$$");
const seconds = (nanos?: number) => (nanos ? `${nanos / 1e9}s` : undefined);

/** The environment values a container sets on top of its image's own. */
export function extraEnv(container: Pick<InspectedContainer, "Config">, image: InspectedImage): string[] {
  const imageEnv = new Set(image.Config?.Env ?? []);
  return (container.Config.Env ?? []).filter((entry) => !imageEnv.has(entry));
}

function serviceOf(project: string, { Config, HostConfig, Mounts, Name, NetworkSettings }: InspectedContainer, image: InspectedImage) {
  const defaults = image.Config ?? {};
  const service: Record<string, unknown> = { image: Config.Image, container_name: Name.replace(/^\//, "") };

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
        : { test: health.Test, interval: seconds(health.Interval), timeout: seconds(health.Timeout), retries: health.Retries || undefined, start_period: seconds(health.StartPeriod) };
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
    if (ports.length) service.ports = [...new Set(ports)];

    if (mode === "bridge") {
      service.network_mode = "bridge";
    } else {
      const networks = Object.keys(NetworkSettings?.Networks ?? {}).map((name) => (name.startsWith(`${project}_`) ? name.slice(project.length + 1) : name));
      if (networks.some((name) => name !== "default")) service.networks = networks;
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
export function composeFromContainers(project: string, containers: { container: InspectedContainer; image: InspectedImage }[]) {
  const services: Record<string, unknown> = {};
  const volumes: Record<string, unknown> = {};
  const networks: Record<string, unknown> = {};

  for (const { container, image } of containers) {
    const key = container.Config.Labels?.["com.docker.compose.service"] ?? container.Name.replace(/^\//, "");
    services[key] = serviceOf(project, container, image);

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
