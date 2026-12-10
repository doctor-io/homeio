import "server-only";

import { mkdir, rm, writeFile } from "node:fs/promises";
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

export async function runAdoptOperation(
  _operationId: string,
  params: AdoptParams,
  emit: (percent: number, step: AdoptStep, message: string) => Promise<void>,
  timing: Timing = DEFAULT_TIMING,
): Promise<void> {
  const name = params.containerName;
  if (!name) throw new Error("No container to take over");
  const label = params.displayName?.trim() || name;

  // read
  await emit(10, "read", `Reading how ${label} runs`);
  const all = await listUnmanagedContainers();
  const target = all.find((entry) => entry.name === name);
  if (!target) throw new Error(`${name} isn't running outside Homeio any more`);
  const group = target.composeProject
    ? [target, ...all.filter((entry) => entry.composeProject === target.composeProject && entry.name !== name)]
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

  // Compose finds a project's containers by label: under the old project name it
  // would recreate the renamed originals and leave nothing to roll back to.
  let stackName = sanitizeStackName(params.appId, label);
  if (group.some((entry) => entry.composeProject === stackName)) stackName = `${stackName}-homeio`;
  const composeContent = composeFromContainers(stackName, inspected.map(({ container, image }) => ({ container, image })));

  // saved
  await emit(30, "saved", `Saving ${label} as a Homeio app`);
  const dir = path.join(resolveStoreStacksRoot(), params.appId);
  const compose = { composePath: path.join(dir, "docker-compose.yml"), envPath: path.join(dir, ".env"), stackName };
  const forgetSaved = async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    await deleteCustomStoreTemplate(params.appId).catch(() => undefined);
  };

  let template: Awaited<ReturnType<typeof upsertCustomStoreTemplate>>;
  try {
    template = await upsertCustomStoreTemplate({
      name: label,
      iconUrl: target.iconUrl ?? undefined,
      sourceType: "docker-compose",
      sourceText: composeContent,
      acknowledgeRisks: true,
    });
    if (template.appId !== params.appId) throw new Error(`Saved as ${template.appId}, expected ${params.appId}`);
    await mkdir(dir, { recursive: true });
    // Written as is, not through materializeInlineStackFiles: that would remap its volumes and ports.
    await writeFile(compose.composePath, composeContent, "utf8");
    await writeFile(compose.envPath, "", "utf8");
  } catch (error) {
    await forgetSaved();
    throw error;
  }

  // rebuild, check
  await emit(55, "rebuild", `Rebuilding ${label}`);
  const moved: { id: string; name: string; wasRunning: boolean; renamed: boolean }[] = [];
  try {
    for (const { entry, container } of inspected) {
      const old = { id: entry.id, name: entry.name, wasRunning: container.State?.Running === true, renamed: false };
      moved.push(old);
      if (old.wasRunning) await docker(`/containers/${old.id}/stop`);
      await docker(`/containers/${old.id}/rename?name=${encodeURIComponent(old.name + OLD_SUFFIX)}`);
      old.renamed = true;
    }
    await runComposeUp(compose);
    await emit(80, "check", `Checking ${label} stays up`);
    await waitUntilRunning(compose, timing);

    await upsertInstalledStack({
      appId: params.appId,
      templateName: template.templateName ?? label,
      stackName,
      composePath: compose.composePath,
      status: "installed",
      webUiPort: portOf(target.dashboardUrl) ?? target.webUiPort,
      env: {},
      markInstalledAt: true,
      displayName: label,
      iconUrl: target.iconUrl ?? template.logoUrl ?? null,
    });
  } catch (error) {
    const failures: string[] = [];
    const attempt = async (what: string, run: () => Promise<unknown>) => {
      try {
        await run();
      } catch (rollbackError) {
        failures.push(`${what}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`);
      }
    };
    await attempt("compose down", () => runComposeDown({ ...compose, removeVolumes: false }));
    for (const old of [...moved].reverse()) {
      if (old.renamed) await attempt(`rename ${old.name}`, () => docker(`/containers/${old.id}/rename?name=${encodeURIComponent(old.name)}`));
      if (old.wasRunning) await attempt(`start ${old.name}`, () => docker(`/containers/${old.id}/start`));
    }
    await forgetSaved();

    logServerAction({ level: "error", layer: "service", action: "apps.adopt", status: "error", message: `Takeover of ${label} failed`, error, meta: { appId: params.appId, rollbackFailures: failures } });
    if (failures.length > 0) {
      throw new Error(`${label} didn't start the new way, and Homeio couldn't fully put the old one back (${failures.join("; ")}).`);
    }
    throw new Error(`${label} didn't start the new way, so Homeio put the old one back.`);
  }

  // The app is Homeio's now; leftovers only cost disk space, so they never fail the operation.
  for (const old of moved) {
    const response = await dockerCall(`/containers/${old.id}`, { method: "DELETE" }).catch(() => null);
    if (!response || (dockerFailed(response) && response.statusCode !== 404)) {
      logServerAction({ level: "warn", layer: "service", action: "apps.adopt", status: "error", message: `Could not delete ${old.name}${OLD_SUFFIX}` });
    }
  }
  for (const entry of group) await deleteContainerCustomization(entry.name).catch(() => undefined);
  invalidateInstalledAppsCache();
}
