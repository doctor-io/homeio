import "server-only";

import { serverEnv } from "@/lib/server/env";

/**
 * The one place that decides how Homeio reaches Docker. Every client
 * (engine calls, container list/stats/info, logs, image pulls, the health
 * watchdog) goes through here, so a Docker-in-Docker lab that sets
 * DOCKER_HOST=tcp://… works everywhere — not just in the one client that
 * remembered to check. The Docker CLI reads DOCKER_HOST itself.
 *
 * Supported DOCKER_HOST forms: tcp://host:port, tcp://host (port 2375),
 * http://host:port, unix:///path/to.sock. Anything else falls back to
 * DOCKER_SOCKET_PATH.
 */
export type DockerEndpoint =
  | { kind: "tcp"; host: string; port: number }
  | { kind: "unix"; socketPath: string };

export function parseDockerEndpoint(env: {
  DOCKER_HOST?: string | undefined;
  DOCKER_SOCKET_PATH?: string | undefined;
}): DockerEndpoint {
  const socketPath = env.DOCKER_SOCKET_PATH?.trim() || "/var/run/docker.sock";
  const raw = env.DOCKER_HOST?.trim();
  if (!raw) return { kind: "unix", socketPath };
  const unix = raw.match(/^unix:\/\/(.+)$/);
  if (unix) return { kind: "unix", socketPath: unix[1] };
  const tcp = raw.match(/^(?:tcp|http):\/\/(\[[^\]]+\]|[^:/]+)(?::(\d+))?\/?$/);
  if (tcp) {
    const host = tcp[1].replace(/^\[|\]$/g, "");
    const port = tcp[2] ? Number(tcp[2]) : 2375;
    if (host && Number.isInteger(port) && port >= 1 && port <= 65535) {
      return { kind: "tcp", host, port };
    }
  }
  return { kind: "unix", socketPath };
}

export function dockerEndpoint(): DockerEndpoint {
  return parseDockerEndpoint({
    DOCKER_HOST: process.env.DOCKER_HOST,
    DOCKER_SOCKET_PATH: serverEnv.DOCKER_SOCKET_PATH,
  });
}

/** Spread into node:http request options. */
export function dockerRequestOptions(
  endpoint: DockerEndpoint = dockerEndpoint(),
): { host: string; port: number } | { socketPath: string } {
  return endpoint.kind === "tcp"
    ? { host: endpoint.host, port: endpoint.port }
    : { socketPath: endpoint.socketPath };
}

export function describeDockerEndpoint(
  endpoint: DockerEndpoint = dockerEndpoint(),
): string {
  return endpoint.kind === "tcp"
    ? `tcp://${endpoint.host}:${endpoint.port}`
    : endpoint.socketPath;
}

/** Docker simply is not there / not answering, as opposed to answering
 * with an error. These repeat on every poll and are logged warn-once. */
export function isDockerUnreachableError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code && ["ENOENT", "ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH",
    "ENETUNREACH", "ECONNRESET", "EPIPE", "EACCES"].includes(code)) return true;
  return error instanceof Error && /timed out/i.test(error.message);
}
