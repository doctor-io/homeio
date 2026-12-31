import "server-only";

import { request } from "node:http";
import { serverEnv } from "@/lib/server/env";

/**
 * One call to the Docker Engine API over its socket, for the containers
 * Homeio runs as components of its own (the tunnel connector, the photo
 * model): what `docker run` does, without spawning the CLI.
 */

export type DockerResponse = { statusCode: number; body: string };

export function dockerCall(path: string, options?: { method?: string; body?: unknown; timeoutMs?: number }): Promise<DockerResponse> {
  const payload = options?.body === undefined ? null : JSON.stringify(options.body);

  // DOCKER_HOST=tcp://host:2375 points at this node's own daemon (HA lab
  // Docker-in-Docker sidecar); default is the local unix socket.
  const dockerHost = process.env.DOCKER_HOST?.match(/^tcp:\/\/([^:/]+):(\d+)$/);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        ...(dockerHost
          ? { host: dockerHost[1], port: Number(dockerHost[2]) }
          : { socketPath: serverEnv.DOCKER_SOCKET_PATH }),
        path,
        method: options?.method ?? "GET",
        headers: {
          Host: "docker",
          ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => resolve({ statusCode: res.statusCode ?? 0, body }));
      },
    );

    req.setTimeout(options?.timeoutMs ?? 120_000, () => {
      req.destroy(new Error("Docker API request timed out"));
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

export const dockerFailed = (response: DockerResponse) => response.statusCode >= 400;
