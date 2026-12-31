import "server-only";

import { logServerAction, withServerTiming } from "@/lib/server/logging/logger";
import { readFile } from "node:fs/promises";
import {
  buildCatalogCategories,
  findStoreCatalogTemplateByAppId,
  getStoreCatalogSnapshot,
  normalizeCategoryId,
} from "@/lib/server/modules/store/catalog";
import {
  findCustomStoreTemplateByAppId,
  listCustomStoreTemplates,
} from "@/lib/server/modules/store/custom-apps";
import {
  findInstalledStackByAppId,
  listInstalledStacksFromDb,
} from "@/lib/server/modules/apps/stacks-repository";
import { resolveInstalledComposePath } from "@/lib/server/modules/apps/installed-compose-path";
import {
  extractPrimaryServiceWithName,
  parseComposeFile,
} from "@/lib/server/modules/docker/compose-parser";
import { isMajorTagUpdate, isTagUpdateAvailable } from "@/lib/server/modules/store/update-check";
import {
  collectDockerConflictSources,
  detectComposeConflicts,
  listListeningTcpPorts,
  publishedHostPorts,
} from "@/lib/server/modules/store/compose-conflicts";
import { CUSTOM_STORE_SOURCE_ID } from "@/lib/shared/contracts/apps";
import type {
  InstalledStackConfig,
  StoreAppDetail,
  StoreAppSummary,
  StoreAppSourceKind,
  StoreOperationAction,
} from "@/lib/shared/contracts/apps";
import { applyWebUiPortOverride } from "@/lib/server/modules/docker/compose-runner";
import { resolveStoreComposeSource, StoreOperationError, startStoreOperation } from "@/lib/server/modules/apps/operations";
import { assertHaSharedWriter } from "@/lib/server/modules/ha/runtime";
import { patchInstalledStackMeta } from "@/lib/server/modules/apps/stacks-repository";

function includesSearch(text: string, search: string) {
  return text.toLowerCase().includes(search.toLowerCase());
}

const STORE_LIST_DESCRIPTION_LIMIT = 220;

function toSummaryDescription(value: string) {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= STORE_LIST_DESCRIPTION_LIMIT) {
    return normalized;
  }

  return `${normalized.slice(0, STORE_LIST_DESCRIPTION_LIMIT - 1).trimEnd()}…`;
}

function toSummary(
  template:
    | Awaited<ReturnType<typeof getStoreCatalogSnapshot>>["apps"][number]
    | Awaited<ReturnType<typeof listCustomStoreTemplates>>[number],
  installed:
    | (Awaited<ReturnType<typeof listInstalledStacksFromDb>>[number] & {
        installedImage?: string | null;
      })
    | undefined,
): StoreAppSummary {
  const sourceKind: StoreAppSourceKind = "isCustom" in template ? "custom" : template.sourceKind;
  const sourceId = "isCustom" in template ? template.appId : template.sourceId;
  const sourceName = "isCustom" in template ? "Custom" : template.sourceName;
  const installedImage = installed?.installedImage ?? null;

  return {
    id: template.appId,
    name: installed?.displayName ?? template.name,
    tagline: template.tagline ?? null,
    description: toSummaryDescription(template.description),
    platform: template.platform,
    categories: template.categories,
    logoUrl: installed?.iconUrl ?? template.logoUrl,
    heroImageUrl: template.screenshots[0] ?? null,
    repositoryUrl: template.repositoryUrl,
    stackFile: template.stackFile,
    status: installed?.status ?? "not_installed",
    webUiPort: installed?.webUiPort ?? template.port ?? null,
    updateAvailable: installed != null && installed.status !== "not_installed"
      ? isTagUpdateAvailable(installedImage, template.image)
      : false,
    installedImage,
    image: template.image ?? null,
    sourceId,
    sourceName,
    sourceKind,
  };
}


async function readInstalledPrimaryService(installed: InstalledStackConfig | null | undefined) {
  if (!installed || installed.status === "not_installed") {
    return null;
  }

  const composePath = resolveInstalledComposePath({
    appId: installed.appId,
    composePath: installed.composePath,
    stackName: installed.stackName,
  });

  try {
    const parsed = parseComposeFile(await readFile(composePath, "utf8"));
    return parsed ? extractPrimaryServiceWithName(parsed, installed.appId)?.service ?? null : null;
  } catch {
    return null;
  }
}

async function resolveInstalledImage(installed: InstalledStackConfig | null | undefined) {
  return (await readInstalledPrimaryService(installed))?.image ?? null;
}

/**
 * On the server's network the app binds its port on the host itself, so a port
 * Homeio's nginx (80, 443), SSH or another app holds makes it restart forever,
 * or take the port from nginx at the next boot. Refuse the move up front.
 */
async function assertServerNetworkPortFree(appId: string, composeSource: string, webUiPort?: number) {
  const parsed = parseComposeFile(composeSource);
  if (!parsed || extractPrimaryServiceWithName(parsed, appId)?.service.networkMode !== "host") return;

  const installed = await findInstalledStackByAppId(appId);
  const current = await readInstalledPrimaryService(installed);
  // Already on the server's network: the port it listens on is its own.
  if (current?.networkMode === "host") return;

  const port = webUiPort ?? installed?.webUiPort;
  // A port the app publishes today is held by its own docker-proxy and freed by the move.
  const ownPorts = current ? publishedHostPorts(current) : [];
  if (typeof port === "number" && !ownPorts.includes(port) && (await listListeningTcpPorts()).has(port)) {
    throw new StoreOperationError(
      `Port ${port} is already in use on this server, so the app cannot listen on it on the server's network. Keep the app's own network, or change the port it listens on.`,
      "port_in_use",
      409,
    );
  }
}

/**
 * A fresh install whose ports are taken used to be accepted, then fail in the
 * background. Refuse it before it is queued, in a sentence that names the port.
 */
async function assertInstallPortsFree(appId: string, askedCompose: string | undefined, askedPort?: number) {
  // A reinstall's own containers hold its ports; the run checks those.
  if (await findInstalledStackByAppId(appId)) return;

  let composeSource = askedCompose ?? "";
  let webUiPort = askedPort;
  if (!composeSource.trim()) {
    // "Install" without changing the settings: the store's own compose, on its own port.
    const template = (await findStoreCatalogTemplateByAppId(appId)) ?? (await findCustomStoreTemplateByAppId(appId));
    // Not in the store, or not readable: the run says so.
    if (!template) return;
    composeSource = await resolveStoreComposeSource(appId).catch(() => "");
    webUiPort ??= template.port ?? undefined;
  }
  // As the run does: the port asked for replaces the compose's own.
  if (webUiPort !== undefined) composeSource = applyWebUiPortOverride(composeSource, webUiPort);

  const parsed = parseComposeFile(composeSource);
  const primary = parsed ? extractPrimaryServiceWithName(parsed, appId)?.service : null;
  const hostNetwork = primary?.networkMode === "host";
  const port = webUiPort ?? (primary ? publishedHostPorts(primary)[0] : undefined);
  if (!hostNetwork && typeof port === "number" && port < 1024) {
    throw new StoreOperationError(
      `Port ${port} is below 1024, and Homeio keeps those for the server. Choose a port from 1024 up.`,
      "port_in_use",
      409,
    );
  }
  if (hostNetwork && typeof port === "number" && (await listListeningTcpPorts()).has(port)) {
    throw new StoreOperationError(`Port ${port} is already in use on this server. Choose another port.`, "port_in_use", 409);
  }

  const [conflict] = detectComposeConflicts({
    composeContent: composeSource,
    appId,
    installedStacks: await listInstalledStacksFromDb(),
    ...(await collectDockerConflictSources(appId)),
  });
  if (conflict) {
    throw new StoreOperationError(`${conflict.detail}. Choose another one.`, conflict.code, 409);
  }
}

export async function getStoreCatalogView(options?: {
  category?: string;
  search?: string;
  installedOnly?: boolean;
  updatesOnly?: boolean;
}) {
  return withServerTiming(
    {
      level: "debug",
      layer: "service",
      action: "store.apps.catalog-view",
      meta: {
        category: options?.category ?? null,
        search: options?.search ?? null,
        installedOnly: Boolean(options?.installedOnly),
        updatesOnly: Boolean(options?.updatesOnly),
      },
    },
    async () => {
      const [catalogSnapshot, customTemplates, installedStacks] = await Promise.all([
        getStoreCatalogSnapshot(),
        listCustomStoreTemplates(),
        listInstalledStacksFromDb(),
      ]);

      const allTemplates = [...catalogSnapshot.apps, ...customTemplates];
      const installedByAppId = new Map(installedStacks.map((item) => [item.appId, item]));
      const installedImageEntries = await Promise.all(
        installedStacks.map(async (stack) => [
          stack.appId,
          await resolveInstalledImage(stack),
        ] as const),
      );
      const installedImageByAppId = new Map(installedImageEntries);

      let templates = allTemplates;

      if (options?.category) {
        const categoryId = normalizeCategoryId(options.category);
        templates = templates.filter((template) =>
          (categoryId === "custom" && "isCustom" in template) ||
          template.categories.some((category) => normalizeCategoryId(category) === categoryId),
        );
      }

      if (options?.search) {
        templates = templates.filter(
          (template) =>
            includesSearch(template.name, options.search as string) ||
            includesSearch(template.description, options.search as string),
        );
      }

      let apps = templates
        .map((template) => {
          const installed = installedByAppId.get(template.appId);
          return toSummary(
            template,
            installed
              ? { ...installed, installedImage: installedImageByAppId.get(template.appId) ?? null }
              : undefined,
          );
        })
        .sort((left, right) => left.name.localeCompare(right.name));

      if (options?.installedOnly) {
        apps = apps.filter((app) => app.status !== "not_installed");
      }

      if (options?.updatesOnly) {
        apps = apps.filter((app) => app.updateAvailable);
      }

      const categories = customTemplates.length === 0
        ? catalogSnapshot.categories
        : buildCatalogCategories({
            apps: [
              ...catalogSnapshot.apps,
              ...customTemplates.map((template) => ({
                categories: [...template.categories, "Custom"],
                sourceId: CUSTOM_STORE_SOURCE_ID,
              })),
            ],
            categoryEntries: [
              ...catalogSnapshot.categories,
              { name: "Custom", description: "Custom compose apps" },
            ],
          });

      return {
        apps,
        categories,
        featuredAppIds: catalogSnapshot.featuredAppIds,
        recommendedAppIds: catalogSnapshot.recommendedAppIds,
        sourcePath: catalogSnapshot.sourcePath,
        sources: catalogSnapshot.sources,
      };
    },
  );
}

export async function listStoreApps(options?: {
  category?: string;
  search?: string;
  installedOnly?: boolean;
  updatesOnly?: boolean;
}) {
  const view = await getStoreCatalogView(options);
  return view.apps;
}

export async function getStoreAppDetail(appId: string): Promise<StoreAppDetail | null> {
  return withServerTiming(
    {
      level: "debug",
      layer: "service",
      action: "store.apps.detail",
      meta: {
        appId,
      },
    },
    async () => {
      const [template, customTemplate, installedConfig] = await Promise.all([
        findStoreCatalogTemplateByAppId(appId),
        findCustomStoreTemplateByAppId(appId),
        findInstalledStackByAppId(appId),
      ]);

      const sourceTemplate = template ?? customTemplate;
      if (!sourceTemplate) {
        return null;
      }

      const summary = toSummary(
        sourceTemplate,
        installedConfig
          ? {
              ...installedConfig,
              installedImage: await resolveInstalledImage(installedConfig),
            }
          : undefined,
      );

      return {
        ...summary,
        description: sourceTemplate.description,
        note: sourceTemplate.note,
        env: sourceTemplate.env,
        screenshots: sourceTemplate.screenshots,
        installedConfig,
      };
    },
  );
}

export async function startAppLifecycleAction(input: {
  appId: string;
  action: StoreOperationAction;
  displayName?: string;
  env?: Record<string, string>;
  webUiPort?: number;
  composeSource?: string;
  removeVolumes?: boolean;
  resetToCatalog?: boolean;
}) {
  return withServerTiming(
    {
      layer: "service",
      action: "store.apps.lifecycle",
      meta: {
        appId: input.appId,
        action: input.action,
      },
    },
    async () => {
      // Backup computer: say so plainly before any Docker/port work.
      // Stopping stays allowed so a computer can always pause its apps.
      if (input.action !== "stop") assertHaSharedWriter();
      if (input.action === "install") {
        await assertInstallPortsFree(input.appId, input.composeSource, input.webUiPort);
      }
      return startStoreOperation({
        appId: input.appId,
        action: input.action,
        displayName: input.displayName,
        env: input.env,
        webUiPort: input.webUiPort,
        composeSource: input.composeSource,
        removeVolumes: input.removeVolumes,
        resetToCatalog: input.resetToCatalog,
      });
    },
  );
}

export async function saveAppSettings(input: {
  appId: string;
  displayName?: string;
  iconUrl?: string | null;
  env?: Record<string, string>;
  webUiPort?: number;
  webUiUrl?: string | null;
  composeSource?: string;
}): Promise<{ operationId?: string }> {
  return withServerTiming(
    {
      layer: "service",
      action: "store.apps.settings.save",
      meta: {
        appId: input.appId,
        hasDisplayName: input.displayName !== undefined,
        hasIconUrl: input.iconUrl !== undefined,
        hasEnv: input.env !== undefined,
        envKeyCount: Object.keys(input.env ?? {}).length,
        hasPort: Boolean(input.webUiPort !== undefined),
        hasWebUiUrl: input.webUiUrl !== undefined,
        hasComposeSource: input.composeSource !== undefined,
      },
      onSuccessMeta: (result) => ({
        triggeredRedeploy: Boolean((result as { operationId?: string }).operationId),
      }),
    },
    async () => {
      assertHaSharedWriter();
      const { appId, displayName, iconUrl, env, webUiPort, webUiUrl, composeSource } =
        input;

      // Before anything is saved, so a refused move leaves the settings untouched.
      if (composeSource !== undefined) await assertServerNetworkPortFree(appId, composeSource, webUiPort);

      // webUiUrl only changes the link we render, so it never warrants a redeploy.
      if (displayName !== undefined || iconUrl !== undefined || webUiUrl !== undefined) {
        await patchInstalledStackMeta(appId, { displayName, iconUrl, webUiUrl });
      }

      if (env !== undefined || webUiPort !== undefined || composeSource !== undefined) {
        const result = await startStoreOperation({
          appId,
          action: "redeploy",
          env,
          webUiPort,
          composeSource,
        });
        return { operationId: result.operationId };
      }

      return {};
    },
  );
}

export async function checkAllAppsForUpdates() {
  // Writes update status, so it is a shared write: main computer only.
  assertHaSharedWriter();
  return withServerTiming(
    {
      layer: "service",
      action: "store.apps.check-updates",
    },
    async () => {
      const [installed, catalogSnapshot, customTemplates] = await Promise.all([
        listInstalledStacksFromDb(),
        getStoreCatalogSnapshot(),
        listCustomStoreTemplates(),
      ]);

      const templateByAppId = new Map(
        [...catalogSnapshot.apps, ...customTemplates].map((t) => [t.appId, t]),
      );

      const results: Array<{ appId: string; updateAvailable: boolean; majorUpdate: boolean }> = [];

      for (const app of installed) {
        if (app.status === "not_installed") {
          continue;
        }

        try {
          const template = templateByAppId.get(app.appId);
          const installedImage = await resolveInstalledImage(app);
          const updateAvailable = isTagUpdateAvailable(installedImage, template?.image);

          const { updateStackUpdateStatus } = await import("@/lib/server/modules/apps/stacks-repository");
          await updateStackUpdateStatus({
            appId: app.appId,
            isUpToDate: !updateAvailable,
          });

          results.push({ appId: app.appId, updateAvailable, majorUpdate: isMajorTagUpdate(installedImage, template?.image) });
        } catch (error) {
          logServerAction({
            level: "warn",
            layer: "service",
            action: "store.apps.check-updates.app",
            status: "error",
            message: "Failed to check updates for app",
            meta: { appId: app.appId },
            error,
          });
        }
      }

      return results;
    },
  );
}
