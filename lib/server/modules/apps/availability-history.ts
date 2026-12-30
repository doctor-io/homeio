import "server-only";

import type { AppAvailability } from "@/lib/shared/contracts/app-availability";
import { parseDockerStatusLine, summarizeContainers } from "@/lib/shared/app-condition";
import type { InstalledApp } from "@/lib/shared/contracts/apps";
import type { DockerContainer } from "@/lib/server/modules/docker/stats";
import { dockerCall } from "@/lib/server/modules/docker/engine";
import { listInstalledAppsFromDb } from "./repository";
import { serverEnv } from "@/lib/server/env";

const SAMPLE_MS = 60_000;
const WINDOW_MINUTES = 1440;
const MAX_APPS = 200;
type Observation = "running" | "unavailable" | "unknown";

export function observeStack(app: Pick<InstalledApp, "stackName" | "composePath">, containers: DockerContainer[]): Observation {
  const project = containers.filter((c) => c.Labels?.["com.docker.compose.project"] === app.stackName);
  const owned = project.filter((c) => c.Labels?.["com.docker.compose.project.config_files"] === app.composePath);
  // A similarly named project may belong to something else. Don't count its state.
  if (project.length !== owned.length) return "unknown";
  const { condition } = summarizeContainers(owned.map((container) => ({
    state: container.State,
    ...parseDockerStatusLine(container.Status),
  })));
  return condition === "running" ? "running" : condition === "unknown" ? "unknown" : "unavailable";
}

export function createAvailabilityHistory() {
  const apps = new Map<string, Map<number, Observation>>();

  function prune(points: Map<number, Observation>, minute: number) {
    for (const key of points.keys()) {
      if (key <= minute - WINDOW_MINUTES || key > minute) points.delete(key);
    }
  }

  function record(observations: ReadonlyMap<string, Observation>, now: number) {
    const minute = Math.floor(now / SAMPLE_MS);
    for (const [id, points] of apps) {
      prune(points, minute);
      if (!points.size) apps.delete(id);
    }
    for (const [id, observation] of observations) {
      const points = apps.get(id) ?? new Map<number, Observation>();
      points.set(minute, observation);
      apps.delete(id);
      apps.set(id, points);
      if (apps.size > MAX_APPS) apps.delete(apps.keys().next().value!);
    }
  }

  function get(appId: string, now: number): AppAvailability {
    const points = apps.get(appId);
    const result: AppAvailability = { runningSamples: 0, unavailableSamples: 0, unknownSamples: 0, lastSampleAt: null };
    if (!points) return result;
    prune(points, Math.floor(now / SAMPLE_MS));
    let latest = -Infinity;
    for (const [minute, observation] of points) {
      latest = Math.max(latest, minute);
      if (observation === "running") result.runningSamples++;
      else if (observation === "unavailable") result.unavailableSamples++;
      else result.unknownSamples++;
    }
    if (Number.isFinite(latest)) result.lastSampleAt = new Date(latest * SAMPLE_MS).toISOString();
    return result;
  }

  return { record, get };
}

type AvailabilityStore = ReturnType<typeof createAvailabilityHistory>;
declare global {
  var __homeioAppAvailability: AvailabilityStore | undefined;
  var __homeioAppAvailabilityStarted: boolean | undefined;
}

const history = (globalThis.__homeioAppAvailability ??= createAvailabilityHistory());

/** At most one Docker list call per minute. A failed Docker query is unknown,
 * never a false outage; missing DB samples are not counted at all. */
export async function sampleAppAvailability(
  loadApps = listInstalledAppsFromDb,
  loadContainers = async (): Promise<DockerContainer[]> => {
    const response = await dockerCall("/containers/json?all=true", { timeoutMs: 10_000 });
    if (response.statusCode !== 200) throw new Error("Docker unavailable");
    const parsed = JSON.parse(response.body) as DockerContainer[];
    if (!Array.isArray(parsed)) throw new Error("Invalid Docker response");
    return parsed;
  },
  store = history,
  now = Date.now,
) {
  const apps = await loadApps();
  if (!apps.length) return;
  const containers = await loadContainers().catch(() => null);
  const observations = new Map<string, Observation>();
  for (const app of apps) {
    observations.set(app.id, containers === null ? "unknown" : observeStack(app, containers));
  }
  store.record(observations, now());
}

export function startAppAvailabilityHistory() {
  if (serverEnv.DEMO_MODE || globalThis.__homeioAppAvailabilityStarted) return;
  globalThis.__homeioAppAvailabilityStarted = true;
  let busy = false;
  const sample = async () => {
    if (busy) return;
    busy = true;
    try {
      await sampleAppAvailability();
    } catch {
      // No DB observation; don't invent one or interrupt the server.
    } finally {
      busy = false;
    }
  };
  void sample();
  setInterval(() => void sample(), SAMPLE_MS).unref();
}

export function getAppAvailability(appId: string) {
  return history.get(appId, Date.now());
}
