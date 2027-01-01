import "server-only";

import { request } from "node:http";
import { LruCache } from "@/lib/server/cache/lru";
import { memoizeAsync } from "@/lib/server/cache/memoize-async";
import { logServerAction } from "@/lib/server/logging/logger";
import { logThrottled } from "@/lib/server/logging/throttled";
import {
  describeDockerEndpoint, dockerRequestOptions, isDockerUnreachableError,
} from "./endpoint";
import type { ContainerStats, DockerInfo } from "@/lib/shared/contracts/docker";
import * as dockerPlatform from "@/lib/server/platform/docker";


const STATS_CACHE_KEY = "all";
const statsCache = new LruCache<ContainerStats[]>(1, 5_000);

export type { ContainerStats };

export type DockerStatsResult = {
  containers: ContainerStats[];
  /** false when the Docker daemon socket is unreachable or returns an error. */
  daemonAvailable: boolean;
};

type DockerContainer = {
  Id: string;
  Names: string[];
  State: string;
  Status: string;
  Image?: string;
  ImageID?: string;
  Labels?: Record<string, string>;
  /**
   * Published port bindings, as Docker reports them. Always came back in the
   * response; only the type left them out, so nothing could read the one thing
   * that says which host ports are actually taken.
   */
  Ports?: {
    IP?: string;
    PrivatePort: number;
    PublicPort?: number;
    Type?: string;
  }[];
};

export type { DockerContainer };

/** The host ports a container publishes, once each: Docker lists IPv4 and IPv6 bindings apart. */
export function publishedPorts(container: Pick<DockerContainer, "Ports">) {
  const seen = new Map<string, { port: number; protocol: string }>();
  for (const binding of container.Ports ?? []) {
    if (!binding.PublicPort) continue;
    const protocol = binding.Type ?? "tcp";
    seen.set(`${binding.PublicPort}/${protocol}`, { port: binding.PublicPort, protocol });
  }
  return [...seen.values()].sort((a, b) => a.port - b.port);
}

type DockerStatsResponse = {
  cpu_stats: {
    cpu_usage: {
      total_usage: number;
      percpu_usage?: number[];
    };
    system_cpu_usage: number;
    online_cpus?: number;
  };
  precpu_stats: {
    cpu_usage: {
      total_usage: number;
    };
    system_cpu_usage: number;
  };
  /** Docker answers `{}` for a stopped container. */
  memory_stats: {
    usage?: number;
    limit?: number;
  };
  networks?: Record<
    string,
    {
      rx_bytes: number;
      tx_bytes: number;
    }
  >;
  blkio_stats: {
    io_service_bytes_recursive?: Array<{
      op: string;
      value: number;
    }>;
  };
};

/**
 * Make HTTP request to Docker socket
 */
export function dockerRequest<T>(path: string, method = "GET"): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        ...dockerRequestOptions(),
        path,
        method,
        headers: {
          Host: "docker",
        },
      },
      (res) => {
        if (res.statusCode && res.statusCode >= 400) {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            body += chunk;
          });
          res.on("end", () => {
            reject(new Error(`Docker API failed (${res.statusCode}): ${body}`));
          });
          return;
        }

        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          // start/stop/restart answer 204 (or 304 when already there) with no body.
          if (body.length === 0) {
            resolve(undefined as T);
            return;
          }
          try {
            const parsed = JSON.parse(body);
            resolve(parsed as T);
          } catch (error) {
            reject(new Error(`Failed to parse Docker response: ${error}`));
          }
        });
      },
    );

    req.on("error", (error) => {
      reject(error);
    });

    req.end();
  });
}

/**
 * Calculate CPU percentage from Docker stats.
 * Result is clamped to [0, cpuCount * 100] to prevent values > 100% per core.
 */
function calculateCpuPercent(stats: DockerStatsResponse): number {
  const cpuDelta =
    stats.cpu_stats.cpu_usage.total_usage -
    stats.precpu_stats.cpu_usage.total_usage;
  const systemDelta =
    stats.cpu_stats.system_cpu_usage - stats.precpu_stats.system_cpu_usage;

  if (systemDelta > 0 && cpuDelta > 0) {
    const cpuCount = stats.cpu_stats.online_cpus || 1;
    const raw = (cpuDelta / systemDelta) * cpuCount * 100;
    return Number(Math.max(0, Math.min(raw, cpuCount * 100)).toFixed(2));
  }

  return 0;
}

/**
 * Calculate memory percentage
 */
function calculateMemoryPercent(stats: DockerStatsResponse): number {
  const { usage = 0, limit = 0 } = stats.memory_stats;
  return limit > 0 ? Number(((usage / limit) * 100).toFixed(2)) : 0;
}

/**
 * Get network stats (total RX/TX across all interfaces)
 */
function getNetworkStats(stats: DockerStatsResponse): {
  rx: number;
  tx: number;
} {
  if (!stats.networks) {
    return { rx: 0, tx: 0 };
  }

  let totalRx = 0;
  let totalTx = 0;

  for (const network of Object.values(stats.networks)) {
    totalRx += network.rx_bytes || 0;
    totalTx += network.tx_bytes || 0;
  }

  return { rx: totalRx, tx: totalTx };
}

/**
 * Get block I/O stats
 */
function getBlockStats(stats: DockerStatsResponse): {
  read: number;
  write: number;
} {
  const ioStats = stats.blkio_stats.io_service_bytes_recursive || [];
  let totalRead = 0;
  let totalWrite = 0;

  for (const io of ioStats) {
    if (io.op === "Read") {
      totalRead += io.value;
    } else if (io.op === "Write") {
      totalWrite += io.value;
    }
  }

  return { read: totalRead, write: totalWrite };
}

/** Poll failures: Docker unreachable is one warning plus a periodic
 * summary, never an error line every few seconds. Real Docker errors
 * still log at their level every time. */
function logDockerPollFailure(
  action: string, message: string, error: unknown, level: "warn" | "error",
) {
  if (isDockerUnreachableError(error)) {
    logThrottled(action, {
      level: "warn", layer: "service", action, status: "error",
      message: `Docker is not reachable at ${describeDockerEndpoint()}; ` +
        "container information is unavailable until it answers.",
      error,
    });
    return;
  }
  logServerAction({ level, layer: "service", action, status: "error", message, error });
}

/**
 * List all containers (catches errors, returns empty array on failure).
 */
export async function listContainers(): Promise<DockerContainer[]> {
  try {
    const containers = await dockerRequest<DockerContainer[]>(
      "/containers/json?all=true",
    );
    return containers;
  } catch (error) {
    logDockerPollFailure(
      "docker.list-containers", "Failed to list Docker containers", error, "error",
    );
    return [];
  }
}

export type ContainerAction = "start" | "stop" | "restart";

/** Start, stop or restart a container by name or id. */
export async function runContainerAction(nameOrId: string, action: ContainerAction) {
  await dockerRequest<void>(
    `/containers/${encodeURIComponent(nameOrId)}/${action}`,
    "POST",
  );
}

/** The restart policy of a container ("unless-stopped", "always", "no"…), or null when it can't be read. */
export async function getContainerRestartPolicy(nameOrId: string): Promise<string | null> {
  try {
    const info = await dockerRequest<{ HostConfig?: { RestartPolicy?: { Name?: string } } }>(
      `/containers/${encodeURIComponent(nameOrId)}/json`,
    );
    return info.HostConfig?.RestartPolicy?.Name ?? null;
  } catch {
    return null;
  }
}

/**
 * Get stats for a specific container
 */
export async function getContainerStats(
  containerId: string,
): Promise<DockerStatsResponse | null> {
  try {
    const stats = await dockerRequest<DockerStatsResponse>(
      `/containers/${containerId}/stats?stream=false`,
    );
    return stats;
  } catch (error) {
    logDockerPollFailure(
      "docker.container-stats",
      `Failed to get stats for container ${containerId}`, error, "warn",
    );
    return null;
  }
}

/**
 * Collect fresh stats from Docker for all containers and update the cache.
 * Calls dockerRequest directly (no catch) so daemon errors propagate to the caller.
 */
async function collectAllContainersStats(): Promise<ContainerStats[]> {
  // May throw — getAllContainersStats handles the error and sets daemonAvailable: false
  const containers = await dockerRequest<DockerContainer[]>(
    "/containers/json?all=true",
  );

  const statsPromises = containers.map(async (container): Promise<ContainerStats | null> => {
    const stats = await getContainerStats(container.Id);

    if (!stats) {
      return null;
    }

    const network = getNetworkStats(stats);
    const blockIO = getBlockStats(stats);

    return {
      id: container.Id,
      name: container.Names[0]?.replace(/^\//, "") || container.Id.slice(0, 12),
      state: container.State,
      cpuPercent: calculateCpuPercent(stats),
      memoryUsed: stats.memory_stats.usage ?? 0,
      memoryLimit: stats.memory_stats.limit ?? 0,
      memoryPercent: calculateMemoryPercent(stats),
      networkRx: network.rx,
      networkTx: network.tx,
      blockRead: blockIO.read,
      blockWrite: blockIO.write,
      status: container.Status,
      publishedPorts: publishedPorts(container),
    } satisfies ContainerStats;
  });

  const results = await Promise.all(statsPromises);
  const statsList = results.filter(
    (stat): stat is ContainerStats => stat !== null,
  );
  statsCache.set(STATS_CACHE_KEY, statsList);
  return statsList;
}

/**
 * Get stats for all containers, returning cached data if fresh (< 5s old).
 * Returns daemonAvailable: false when the Docker daemon socket cannot be reached.
 */
export async function getAllContainersStats(): Promise<DockerStatsResult> {
  try {
    const cached = statsCache.get(STATS_CACHE_KEY);
    if (cached) return { containers: cached, daemonAvailable: true };

    const containers = await collectAllContainersStats();
    return { containers, daemonAvailable: true };
  } catch (error) {
    logDockerPollFailure(
      "docker.all-stats",
      "Failed to get Docker container stats — daemon may be unavailable", error, "warn",
    );
    return { containers: [], daemonAvailable: false };
  }
}

type DockerDaemonInfo = {
  ServerVersion: string;
  Driver: string;
  CgroupDriver: string;
  Images: number;
};

// `docker compose version` spawns the docker CLI and its compose plugin (three
// processes) and only changes when Docker is upgraded: ask every 10 minutes.
const COMPOSE_VERSION_TTL_MS = 10 * 60_000;

const readComposeVersion = memoizeAsync(async () => {
  try {
    return (await dockerPlatform.composeVersion()) ?? "--";
  } catch {
    // compose plugin not installed or unavailable
    return "--";
  }
}, COMPOSE_VERSION_TTL_MS);

/**
 * Fetch Docker engine metadata from the /info endpoint.
 * Returns null when the daemon socket is unreachable.
 */
export async function getDockerInfo(): Promise<DockerInfo | null> {
  try {
    const [info, composeVersion] = await Promise.all([
      dockerRequest<DockerDaemonInfo>("/info"),
      readComposeVersion(),
    ]);

    return {
      engineVersion: info.ServerVersion,
      composeVersion,
      storageDriver: info.Driver,
      cgroupDriver: info.CgroupDriver,
      images: info.Images,
    };
  } catch (error) {
    logDockerPollFailure(
      "docker.info",
      "Failed to fetch Docker engine info — daemon may be unavailable", error, "warn",
    );
    return null;
  }
}
