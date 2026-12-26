import "server-only";

import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { logServerAction } from "@/lib/server/logging/logger";
import { composeFromContainers, type InspectedContainer, type InspectedImage } from "@/lib/server/modules/apps/compose-from-containers";
import { invalidateInstalledAppsCache } from "@/lib/server/modules/apps/service";
import { findInstalledStackByAppId, upsertInstalledStack } from "@/lib/server/modules/apps/stacks-repository";
import { getComposeStatus, runComposeDown, runComposeUp, sanitizeStackName } from "@/lib/server/modules/docker/compose-runner";
import { deleteContainerCustomization } from "@/lib/server/modules/docker/container-customizations";
import { dockerCall, dockerFailed } from "@/lib/server/modules/docker/engine";
import { dockerRequest } from "@/lib/server/modules/docker/stats";
import { listUnmanagedContainers } from "@/lib/server/modules/docker/unmanaged-containers";
import { deleteCustomStoreTemplate, findCustomStoreTemplateByAppId, upsertCustomStoreTemplate } from "@/lib/server/modules/store/custom-apps";
import { resolveStoreStacksRoot } from "@/lib/server/storage/data-root";
import { writeFileAtomic } from "@/lib/server/storage/write-file-atomic";

/**
 * Let Homeio manage containers it did not deploy: write a compose file from
 * how they run, register it as a custom app, then swap the containers for
 * ones compose owns. The old containers are only renamed until the new ones
 * stay up, so a failure puts them back as they were.
 */

/** The four steps of the takeover board; the dialog maps them by these ids. */
export type AdoptStep = "read" | "saved" | "rebuild" | "check";
export type AdoptParams = { appId: string; containerName?: string; displayName?: string };
type Timing = { pollMs: number; stableMs: number; timeoutMs: number };
type Inspected = InspectedContainer & { Image: string; State?: { Running?: boolean } };

const DEFAULT_TIMING: Timing = { pollMs: 2_000, stableMs: 10_000, timeoutMs: 60_000 };
const OLD_SUFFIX = "-before-homeio";

/** The id upsertCustomStoreTemplate gives an app of that name (its slugify rule). */
export function adoptAppIdFor(displayName: string) {
  const slug = displayName.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `custom-${slug || "app"}`;
}

export function adoptRenameMessage(label: string) {
  return `Homeio already has an app called ${label}. Rename this one first with Name, icon and link.`;
}

/** The name the app gets: the one given in Homeio, or the Docker name when that one has no letters or digits. */
export function adoptLabelFor(container: { name: string; displayName: string | null }) {
  const given = container.displayName?.trim() ?? "";
  return /[a-z0-9]/i.test(given) ? given : container.name;
}

export class AdoptConflictError extends Error {
  readonly code = "app_exists";
  readonly statusCode = 409;
}

async function docker(apiPath: string, method = "POST") {
  const response = await dockerCall(apiPath, { method });
  // 304: already stopped or started.
  if (dockerFailed(response) && response.statusCode !== 304) {
    throw new Error(`Docker ${method} ${apiPath} failed (${response.statusCode}): ${response.body}`);
  }
}

const portOf = (url: string | null) => {
  try {
    const port = url ? Number(new URL(url).port) : 0;
    return port > 0 ? port : null;
  } catch {
    return null;
  }
};

async function waitUntilRunning(compose: { composePath: string; envPath: string; stackName: string }, timing: Timing) {
  const deadline = Date.now() + timing.timeoutMs;
  let runningSince: number | null = null;
  while (Date.now() < deadline) {
    if ((await getComposeStatus(compose)) === "running") {
      runningSince ??= Date.now();
      if (Date.now() - runningSince >= timing.stableMs) return;
    } else {
      // A container in a restart loop drops out of "running": start counting again.
      runningSince = null;
    }
    await new Promise((resolve) => setTimeout(resolve, timing.pollMs));
  }
  throw new Error("The new containers did not stay up");
}

type Group = Awaited<ReturnType<typeof listUnmanagedContainers>>;
type Old = { id: string; name: string; wasRunning: boolean; renamed: boolean };
type ComposeFiles = { composePath: string; envPath: string; stackName: string };

/** The container and every other one of its compose project, as Docker sees them. */
async function readProject(params: AdoptParams & { containerName: string }, label: string) {
  const all = await listUnmanagedContainers();
  const target = all.find((entry) => entry.name === params.containerName);
  if (!target) throw new Error(`${params.containerName} isn't running outside Homeio any more`);
  const group: Group = target.composeProject
    ? [target, ...all.filter((entry) => entry.composeProject === target.composeProject && entry.name !== target.name)]
    : [target];
  if (group.some((entry) => entry.isHomeio)) throw new Error("Homeio's own containers can't be taken over");
  if ((await findInstalledStackByAppId(params.appId)) || (await findCustomStoreTemplateByAppId(params.appId))) {
    throw new Error(adoptRenameMessage(label));
  }

  const inspected = await Promise.all(
    group.map(async (entry) => {
      const container = await dockerRequest<Inspected>(`/containers/${entry.id}/json`);
      const image = await dockerRequest<InspectedImage>(`/images/${encodeURIComponent(container.Image)}/json`).catch(() => ({}));
      return { entry, container, image };
    }),
  );
  return { target, group, inspected };
}

/** Undo what saveApp wrote. */
async function forgetSaved(appId: string) {
  await rm(path.join(resolveStoreStacksRoot(), appId), { recursive: true, force: true }).catch(() => undefined);
  await deleteCustomStoreTemplate(appId).catch(() => undefined);
}

/** Register the custom app and write its compose file, or leave nothing behind. */
async function saveApp(appId: string, label: string, iconUrl: string | null, compose: ComposeFiles, composeContent: string) {
  try {
    const template = await upsertCustomStoreTemplate({
      name: label,
      iconUrl: iconUrl ?? undefined,
      sourceType: "docker-compose",
      // The store reads a custom app's id from a top-level name; the stack file keeps it for compose.
      sourceText: composeContent.replace(/^name: .*\n/m, ""),
      acknowledgeRisks: true,
    });
    if (template.appId !== appId) throw new Error(`Saved as ${template.appId}, expected ${appId}`);
    await mkdir(path.dirname(compose.composePath), { recursive: true });
    // Written as is, not through materializeInlineStackFiles: that would remap its volumes and ports.
    await writeFileAtomic(compose.composePath, composeContent);
    await writeFileAtomic(compose.envPath, "");
    return template;
  } catch (error) {
    await forgetSaved(appId);
    throw error;
  }
}

/** Stop and rename the old containers, recording each step so a rollback undoes exactly that. */
async function moveAside(inspected: { entry: { id: string; name: string }; container: Inspected }[], moved: Old[]) {
  for (const { entry, container } of inspected) {
    const old: Old = { id: entry.id, name: entry.name, wasRunning: container.State?.Running === true, renamed: false };
    moved.push(old);
    if (old.wasRunning) await docker(`/containers/${old.id}/stop`);
    await docker(`/containers/${old.id}/rename?name=${encodeURIComponent(old.name + OLD_SUFFIX)}`);
    old.renamed = true;
  }
}

/** Take the new containers down and put the old ones back; returns what could not be undone. */
async function putBack(compose: ComposeFiles, moved: Old[]) {
  const failures: string[] = [];
  const attempt = async (what: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (error) {
      failures.push(`${what}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  await attempt("compose down", () => runComposeDown({ ...compose, removeVolumes: false }));
  for (const old of [...moved].reverse()) {
    if (old.renamed) await attempt(`rename ${old.name}`, () => docker(`/containers/${old.id}/rename?name=${encodeURIComponent(old.name)}`));
    if (old.wasRunning) await attempt(`start ${old.name}`, () => docker(`/containers/${old.id}/start`));
  }
  return failures;
}

/** The app is Homeio's now; leftovers only cost disk space, so they never fail the operation. */
async function deleteOld(moved: Old[], group: Group) {
  for (const old of moved) {
    const response = await dockerCall(`/containers/${old.id}`, { method: "DELETE" }).catch(() => null);
    if (!response || (dockerFailed(response) && response.statusCode !== 404)) {
      logServerAction({ level: "warn", layer: "service", action: "apps.adopt", status: "error", message: `Could not delete ${old.name}${OLD_SUFFIX}` });
    }
  }
  for (const entry of group) await deleteContainerCustomization(entry.name).catch(() => undefined);
}

export async function runAdoptOperation(
  _operationId: string,
  params: AdoptParams,
  emit: (percent: number, step: AdoptStep, message: string) => Promise<void>,
  timing: Timing = DEFAULT_TIMING,
): Promise<void> {
  const containerName = params.containerName;
  if (!containerName) throw new Error("No container to take over");
  const label = params.displayName?.trim() || containerName;

  await emit(10, "read", `Reading how ${label} runs`);
  const { target, group, inspected } = await readProject({ ...params, containerName }, label);
  // Compose finds a project's containers by label: under the old project name it
  // would recreate the renamed originals and leave nothing to roll back to.
  let stackName = sanitizeStackName(params.appId, label);
  if (group.some((entry) => entry.composeProject === stackName)) stackName = `${stackName}-homeio`;
  const webUiPort = portOf(target.dashboardUrl) ?? target.webUiPort;
  const composeContent = composeFromContainers(
    stackName,
    inspected.map(({ container, image }) => ({ container, image })),
    { webPort: webUiPort ?? undefined },
  );

  await emit(30, "saved", `Saving ${label} as a Homeio app`);
  const dir = path.join(resolveStoreStacksRoot(), params.appId);
  const compose: ComposeFiles = { composePath: path.join(dir, "docker-compose.yml"), envPath: path.join(dir, ".env"), stackName };
  const template = await saveApp(params.appId, label, target.iconUrl, compose, composeContent);

  await emit(55, "rebuild", `Rebuilding ${label}`);
  const moved: Old[] = [];
  try {
    await moveAside(inspected, moved);
    await runComposeUp(compose);
    await emit(80, "check", `Checking ${label} stays up`);
    await waitUntilRunning(compose, timing);
    await upsertInstalledStack({
      appId: params.appId,
      templateName: template.templateName ?? label,
      stackName,
      composePath: compose.composePath,
      status: "installed",
      webUiPort,
      env: {},
      markInstalledAt: true,
      displayName: label,
      iconUrl: target.iconUrl ?? template.logoUrl ?? null,
    });
  } catch (error) {
    const failures = await putBack(compose, moved);
    await forgetSaved(params.appId);
    logServerAction({ level: "error", layer: "service", action: "apps.adopt", status: "error", message: `Takeover of ${label} failed`, error, meta: { appId: params.appId, rollbackFailures: failures } });
    if (failures.length > 0) {
      throw new Error(`${label} didn't start the new way, and Homeio couldn't fully put the old one back (${failures.join("; ")}).`);
    }
    throw new Error(`${label} didn't start the new way, so Homeio put the old one back.`);
  }

  await deleteOld(moved, group);
  invalidateInstalledAppsCache();
}
