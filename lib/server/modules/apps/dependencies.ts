import "server-only";

import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import yaml from "js-yaml";
import { dockerCall } from "@/lib/server/modules/docker/engine";
import type { DockerContainer } from "@/lib/server/modules/docker/stats";
import { resolveStoreStacksRoot } from "@/lib/server/storage/data-root";
import type { AppDependencies, AppDependency, AppDependencyService } from "@/lib/shared/contracts/app-dependencies";
import type { InstalledStackConfig } from "@/lib/shared/contracts/apps";
import { parseDockerStatusLine, summarizeContainers } from "@/lib/shared/app-condition";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function names(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : Object.keys(record(value));
}

function dependencies(value: unknown): AppDependency[] {
  return names(value).map((service) => {
    const config = record(record(value)[service]);
    const condition = config.condition;
    return {
      service,
      condition: condition === "service_started" || condition === "service_healthy" || condition === "service_completed_successfully" ? condition : null,
      optional: config.required === false,
    };
  });
}

export function summarizeDependencies(source: string, containers: DockerContainer[] | null, stack: Pick<InstalledStackConfig, "stackName" | "composePath">): AppDependencies {
  const document = record(yaml.load(source));
  const definitions = Object.entries(record(document.services));
  if (!definitions.length) throw new Error("Compose contains no services");
  let incompleteDefinition = Boolean(document.include);
  const project = containers?.filter((c) => c.Labels?.["com.docker.compose.project"] === stack.stackName) ?? [];
  const own = project.filter((c) => c.Labels?.["com.docker.compose.project.config_files"] === stack.composePath);
  const runtimeAvailable = containers !== null && own.length === project.length;
  const services: AppDependencyService[] = definitions.map(([name, value]) => {
    const service = record(value);
    incompleteDefinition ||= Boolean(service.extends || service.links || service.volumes_from || service.network_mode);
    const matches = own.filter((c) => c.Labels?.["com.docker.compose.service"] === name);
    return {
      name,
      dependencies: dependencies(service.depends_on),
      networks: service.networks === undefined && !service.network_mode ? ["default"] : names(service.networks),
      mountCount: Array.isArray(service.volumes) ? service.volumes.length : 0,
      status: !runtimeAvailable ? "unknown" : !matches.length ? "not_created" : summarizeContainers(matches.map((c) => ({
        state: c.State,
        ...parseDockerStatusLine(c.Status),
      }))).condition,
    };
  });
  return { services, runtimeAvailable, incompleteDefinition };
}

export async function getAppDependencies(stack: InstalledStackConfig): Promise<AppDependencies> {
  const root = await realpath(resolveStoreStacksRoot());
  const actual = await realpath(stack.composePath);
  const relative = path.relative(root, actual);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || actual !== path.join(await realpath(path.dirname(stack.composePath)), path.basename(stack.composePath))) {
    throw new Error("Compose outside the managed stacks folder");
  }
  const info = await stat(actual);
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error("Unsupported Compose file");
  const raw = await readFile(actual, "utf8");
  const containers = await dockerCall("/containers/json?all=true", { timeoutMs: 10_000 }).then((res) => {
    if (res.statusCode !== 200) return null;
    const parsed = JSON.parse(res.body) as DockerContainer[];
    return Array.isArray(parsed) ? parsed : null;
  }).catch(() => null);
  return summarizeDependencies(raw, containers, stack);
}
