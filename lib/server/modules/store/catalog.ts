import "server-only";

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { LruCache } from "@/lib/server/cache/lru";
import { serverEnv } from "@/lib/server/env";
import { logServerAction, withServerTiming } from "@/lib/server/logging/logger";
import { ensureDataRootDirectories } from "@/lib/server/storage/data-root";
import * as git from "@/lib/server/platform/git";
import * as archive from "@/lib/server/platform/archive";
import {
  type AppDefinition,
  parseComposeToApp,
} from "@/lib/server/modules/store/casaos-compose-mapper";
import { parseHomeioApp, parseHomeioStore } from "@/lib/server/modules/store/homeio-mapper";
import {
  HOMEIO_STORE_DIRNAME,
  HOMEIO_STORE_REPO_URL,
  OFFICIAL_STORE_SOURCE_ID,
  mutateStoreCatalogSources,
  readStoreCatalogConfig,
  readStoreCatalogSources,
  resolveStoreCatalogsRoot,
  writeStoreCatalogConfig,
} from "@/lib/server/modules/store/catalog-config";
import type {
  StoreCatalogCategory,
  StoreCatalogSource,
  StoreCatalogSourceKind,
} from "@/lib/shared/contracts/apps";


const APPS_DIRECTORY_CANDIDATES = ["Apps", "Store"] as const;
const REMOTE_SOURCE_DIRNAME = "sources";
const STORE_ASSET_URL_PREFIX = "/api/v1/store/assets";
/** The only files a store hands to the browser: an app's icon and screenshots. */
const STORE_ASSET_PATTERN =
  /^(?:Apps|Store)\/[a-z0-9][a-z0-9-]*\/(?:icon\.(?:svg|png|webp)|screenshots\/[A-Za-z0-9._-]+\.webp)$/;
const STORE_ASSET_TYPES: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
};

type CasaosCategoryEntry = {
  name?: unknown;
  description?: unknown;
};

type CasaosAppReference = {
  appid?: unknown;
};

export type StoreCatalogTemplate = AppDefinition & {
  sourceId: string;
  sourceName: string;
  sourceKind: StoreCatalogSourceKind;
};

export type StoreCatalogSnapshot = {
  apps: StoreCatalogTemplate[];
  categories: StoreCatalogCategory[];
  featuredAppIds: string[];
  recommendedAppIds: string[];
  sourcePath: string;
  sources: StoreCatalogSource[];
};

type SourceSnapshot = {
  source: StoreCatalogSource;
  apps: StoreCatalogTemplate[];
  categoryEntries: CasaosCategoryEntry[];
  featuredAppIds: string[];
  recommendedAppIds: string[];
  sourcePath: string;
};

type CacheEntry = {
  signature: string;
  snapshot: SourceSnapshot;
  /** Serve the cached snapshot without touching disk until this timestamp. */
  revalidateAfter: number;
};

const catalogCache = new LruCache<CacheEntry>(16, serverEnv.STORE_CATALOG_TTL_MS);

/**
 * How long a cached snapshot is trusted before we re-stat the catalog to check
 * for on-disk changes. Building the signature costs one stat per app (the CasaOS
 * store ships ~1000), so doing it per request pegged the CPU and starved the
 * libuv fs pool — every App Store search keystroke walked the whole catalog.
 * Explicit syncs (refreshStoreCatalogSource) bypass this entirely.
 */
const CATALOG_REVALIDATE_INTERVAL_MS = 30_000;

/**
 * The revalidation in progress per source. Every request that arrived once the
 * interval had elapsed used to run its own ~1000 stats: fifty desktops loading
 * together meant fifty thousand stats queued on the four libuv threads, and
 * every file read in Homeio waited seconds behind them. They now share one.
 */
const snapshotRevalidations = new Map<string, Promise<SourceSnapshot>>();

export function normalizeCategoryId(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, "-");
}

function defaultCatalogPath() {
  return path.join(resolveStoreCatalogsRoot(), HOMEIO_STORE_DIRNAME);
}

function isStoreSourceClientError(message: string) {
  return (
    /must use https/i.test(message) ||
    /already exists/i.test(message) ||
    /cannot be disabled/i.test(message) ||
    /cannot be removed/i.test(message) ||
    /must contain an Apps or Store directory/i.test(message) ||
    /unsafe archive path/i.test(message)
  );
}

function resolveRemoteSourceDirectory(sourceId: string) {
  return path.join(resolveStoreCatalogsRoot(), REMOTE_SOURCE_DIRNAME, sourceId);
}

function normalizeRemoteSourceName(url: string, preferredName?: string) {
  if (preferredName?.trim()) {
    return preferredName.trim();
  }

  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split("/").filter(Boolean);
    const lastPart = parts.at(-1)?.replace(/\.zip$/i, "") ?? parsed.hostname;
    return lastPart.length > 0 ? lastPart : parsed.hostname;
  } catch {
    return "Remote App Store";
  }
}

async function resolveConfiguredCatalogPath() {
  await ensureDataRootDirectories();
  const config = await readStoreCatalogConfig();
  return config?.defaultCatalogPath ?? defaultCatalogPath();
}

async function resolveAppsDirectory(repoPath: string) {
  for (const candidate of APPS_DIRECTORY_CANDIDATES) {
    const fullPath = path.join(/* turbopackIgnore: true */ repoPath, candidate);
    if (existsSync(/* turbopackIgnore: true */ fullPath)) {
      return fullPath;
    }
  }

  throw new Error(`Catalog apps directory not found in ${repoPath}`);
}

async function ensureCatalogRoot(directoryPath: string) {
  try {
    await resolveAppsDirectory(directoryPath);
    return directoryPath;
  } catch {
    const entries = await readdir(directoryPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const nestedRoot = path.join(directoryPath, entry.name);
      try {
        await resolveAppsDirectory(nestedRoot);
        return nestedRoot;
      } catch {
        // Keep searching.
      }
    }
  }

  throw new Error("Catalog archive must contain an Apps or Store directory");
}

/**
 * A `.git` entry is not proof of a usable checkout: an interrupted clone or a
 * partially cleaned directory leaves the subdirectories behind without HEAD or
 * config, and every git command there fails with "not a git repository".
 */
async function cloneOfficialCatalogRepo(absoluteTarget: string) {
  await git.shallowClone(HOMEIO_STORE_REPO_URL, absoluteTarget);
}

async function ensureOfficialCatalogRepo(targetPath: string, options?: { forceSync?: boolean }) {
  const absoluteTarget = path.resolve(targetPath);

  await ensureDataRootDirectories();
  await mkdir(path.dirname(absoluteTarget), { recursive: true });

  if (!existsSync(absoluteTarget)) {
    await cloneOfficialCatalogRepo(absoluteTarget);
  } else if (options?.forceSync) {
    if (await git.isRepository(absoluteTarget)) {
      await git.resetToRemoteHead(absoluteTarget);
    } else {
      // The catalog is a disposable mirror of a public repository, so replacing
      // an unusable checkout costs nothing and is what the user asked for by
      // pressing refresh. Without this the store stays broken for good.
      await rm(absoluteTarget, { recursive: true, force: true });
      await cloneOfficialCatalogRepo(absoluteTarget);
    }
  }

  // This runs on every App Store request. Writing takes the registry lock and
  // rewrites the file, so every store request used to queue behind the others:
  // record the catalog only after a sync or when its location changed.
  const recorded = await readStoreCatalogConfig();
  const moved =
    recorded?.defaultCatalogPath !== absoluteTarget || recorded.repoUrl !== HOMEIO_STORE_REPO_URL;
  if (moved || options?.forceSync) {
    await writeStoreCatalogConfig({
      defaultCatalogPath: absoluteTarget,
      repoUrl: HOMEIO_STORE_REPO_URL,
    });
  }

  return absoluteTarget;
}

async function readJsonFile<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function collectComposePaths(appsDirectory: string) {
  const entries = await readdir(appsDirectory, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(appsDirectory, entry.name, "docker-compose.yml"))
    .filter((composePath) => existsSync(composePath))
    .sort((left, right) => left.localeCompare(right));
}

async function buildSignature(repoPath: string, composePaths: string[], homeioFormat: boolean) {
  const watchedFiles = [
    path.join(repoPath, "category-list.json"),
    path.join(repoPath, "featured-apps.json"),
    path.join(repoPath, "recommend-list.json"),
    ...composePaths,
    // Only for the Homeio format: the CasaOS store has ~1000 apps and these
    // would triple the stats a revalidation costs. The app folder and its
    // screenshots folder change when an icon or a screenshot is added.
    ...(homeioFormat
      ? [
          path.join(repoPath, "store.yml"),
          ...composePaths.flatMap((composePath) => {
            const appDir = path.dirname(composePath);
            return [path.join(appDir, "homeio.yml"), appDir, path.join(appDir, "screenshots")];
          }),
        ]
      : []),
  ];

  const parts = await Promise.all(
    watchedFiles.map(async (filePath) => {
      try {
        const info = await stat(filePath);
        return `${filePath}:${info.mtimeMs}:${info.size}`;
      } catch {
        return `${filePath}:missing`;
      }
    }),
  );

  return parts.join("|");
}

function mapCatalogApp(
  input: AppDefinition,
  repoPath: string,
  source: StoreCatalogSource,
): StoreCatalogTemplate {
  return {
    ...input,
    repositoryUrl: source.url,
    stackFile: path.relative(repoPath, input.composePath),
    sourceId: source.id,
    sourceName: source.name,
    sourceKind: source.kind,
  };
}

export function buildCatalogCategories(input: {
  apps: Pick<StoreCatalogTemplate, "categories" | "sourceId">[];
  categoryEntries: CasaosCategoryEntry[];
}) {
  const categories = new Map<string, StoreCatalogCategory>();
  for (const item of input.categoryEntries) {
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const id = normalizeCategoryId(name);
    if (!id || categories.has(id)) continue;
    categories.set(id, {
      id,
      name,
      description: (typeof item.description === "string" && item.description.trim()) || `${name} apps`,
      appCount: 0,
      appCountBySource: Object.create(null),
    });
  }

  const unlisted = new Map<string, StoreCatalogCategory>();
  for (const app of input.apps) {
    const counted = new Set<string>();
    for (const name of app.categories) {
      const id = normalizeCategoryId(name);
      if (!id || counted.has(id)) continue;
      counted.add(id);
      let category = categories.get(id) ?? unlisted.get(id);
      if (!category) {
        category = {
          id,
          name,
          description: `${name} apps`,
          appCount: 0,
          appCountBySource: Object.create(null),
        };
        unlisted.set(id, category);
      }
      category.appCount += 1;
      category.appCountBySource[app.sourceId] = (category.appCountBySource[app.sourceId] ?? 0) + 1;
    }
  }

  return [
    ...Array.from(categories.values()).filter((category) => category.appCount > 0),
    ...Array.from(unlisted.values()).sort((left, right) => left.name.localeCompare(right.name)),
  ];
}

function normalizeReferences(entries: CasaosAppReference[]) {
  return entries
    .map((entry) => (typeof entry.appid === "string" ? entry.appid.trim() : ""))
    .filter((appid) => appid.length > 0);
}

async function buildSourceSnapshot(
  repoPath: string,
  source: StoreCatalogSource,
  options?: { bypassCache?: boolean },
): Promise<SourceSnapshot> {
  const cached = options?.bypassCache ? null : catalogCache.get(source.id);
  if (cached && Date.now() < cached.revalidateAfter) {
    return cached.snapshot;
  }
  if (options?.bypassCache) {
    return revalidateSourceSnapshot(repoPath, source, null);
  }

  const pending = snapshotRevalidations.get(source.id);
  if (pending) return pending;

  const revalidation = revalidateSourceSnapshot(repoPath, source, cached).finally(() => {
    if (snapshotRevalidations.get(source.id) === revalidation) {
      snapshotRevalidations.delete(source.id);
    }
  });
  snapshotRevalidations.set(source.id, revalidation);
  return revalidation;
}

/** Re-reads the catalog when its files changed since `cached` was built, else keeps `cached`. */
async function revalidateSourceSnapshot(
  repoPath: string,
  source: StoreCatalogSource,
  cached: CacheEntry | null,
): Promise<SourceSnapshot> {
  const appsDirectory = await resolveAppsDirectory(repoPath);
  const composePaths = await collectComposePaths(appsDirectory);
  const homeioFormat = existsSync(path.join(repoPath, "store.yml"));
  const signature = await buildSignature(repoPath, composePaths, homeioFormat);
  if (cached && cached.signature === signature) {
    catalogCache.set(
      source.id,
      { ...cached, revalidateAfter: Date.now() + CATALOG_REVALIDATE_INTERVAL_MS },
      serverEnv.STORE_CATALOG_TTL_MS,
    );
    return cached.snapshot;
  }

  // A store.yml marks the Homeio format; anything else is read as a CasaOS store.
  const homeioStore = homeioFormat ? parseHomeioStore(repoPath) : null;
  const [categoryEntries, featuredEntries, recommendedEntries] = homeioStore
    ? [
        homeioStore.categoryEntries,
        homeioStore.featuredAppIds.map((appid) => ({ appid })),
        homeioStore.recommendedAppIds.map((appid) => ({ appid })),
      ]
    : await Promise.all([
        readJsonFile<CasaosCategoryEntry[]>(path.join(repoPath, "category-list.json"), []),
        readJsonFile<CasaosAppReference[]>(path.join(repoPath, "featured-apps.json"), []),
        readJsonFile<CasaosAppReference[]>(path.join(repoPath, "recommend-list.json"), []),
      ]);

  const apps = composePaths
    .map((composePath) => {
      try {
        const definition = homeioStore
          ? parseHomeioApp(path.dirname(composePath), {
              categoryNames: homeioStore.categoryNames,
              assetUrl: (storePath) => `${STORE_ASSET_URL_PREFIX}/${source.id}/${storePath}`,
            })
          : parseComposeToApp(composePath);
        return mapCatalogApp(definition, repoPath, source);
      } catch (error) {
        // A single broken upstream YAML (duplicate keys, malformed indentation,
        // etc.) used to crash the whole catalog bootstrap and take down
        // /api/auth/register. Log it and skip the entry so the rest of the
        // catalog still loads.
        logServerAction({
          level: "warn",
          layer: "service",
          action: "store.catalog.skip",
          status: "error",
          error,
          meta: { composePath, sourceId: source.id },
        });
        return null;
      }
    })
    .filter((app): app is NonNullable<typeof app> => app !== null)
    .sort((left, right) => left.name.localeCompare(right.name));

  const snapshot: SourceSnapshot = {
    source,
    apps,
    categoryEntries,
    featuredAppIds: normalizeReferences(featuredEntries),
    recommendedAppIds: normalizeReferences(recommendedEntries),
    sourcePath: repoPath,
  };

  catalogCache.set(
    source.id,
    {
      signature,
      snapshot,
      revalidateAfter: Date.now() + CATALOG_REVALIDATE_INTERVAL_MS,
    },
    serverEnv.STORE_CATALOG_TTL_MS,
  );
  return snapshot;
}

async function downloadRemoteCatalogArchive(source: StoreCatalogSource) {
  const parsedUrl = new URL(source.url);
  if (parsedUrl.protocol !== "https:") {
    throw new Error("Store source must use https");
  }

  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "homeio-store-source-"));
  const zipPath = path.join(tempRoot, "catalog.zip");
  const extractRoot = resolveRemoteSourceDirectory(source.id);

  try {
    const response = await fetch(source.url, {
      cache: "no-store",
    });

    if (!response.ok) {
      throw new Error(`Failed to download source (${response.status})`);
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    await writeFile(zipPath, buffer);

    await rm(extractRoot, { recursive: true, force: true });
    await mkdir(extractRoot, { recursive: true });
    // Lists, checks every entry, then extracts — the three cannot be
    // separated any more, which is the point of putting it there.
    await archive.extract(zipPath, extractRoot);

    return await ensureCatalogRoot(extractRoot);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

function toSourceErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Unknown store source error";
}

async function updateStoredSource(
  sourceId: string,
  updater: (source: StoreCatalogSource) => StoreCatalogSource,
) {
  return mutateStoreCatalogSources((sources) => {
    const source = sources.find((entry) => entry.id === sourceId);
    if (!source) {
      throw new Error("Store source not found");
    }

    const updated = updater(source);
    return {
      sources: sources.map((entry) => (entry.id === sourceId ? updated : entry)),
      result: updated,
    };
  });
}

async function loadEnabledSourceSnapshots(options?: { bypassCache?: boolean }) {
  await ensureDataRootDirectories();
  const sources = await readStoreCatalogSources();
  const snapshots: SourceSnapshot[] = [];
  const effectiveSources: StoreCatalogSource[] = [];

  for (const source of sources) {
    if (!source.enabled) {
      effectiveSources.push(source);
      continue;
    }

    if (source.kind === "remote" && source.status === "error") {
      effectiveSources.push(source);
      continue;
    }

    try {
      let sourcePath = source.sourcePath;
      let nextSource = source;

      if (source.kind === "official") {
        sourcePath = await ensureOfficialCatalogRepo(source.sourcePath);
        if (sourcePath !== source.sourcePath) {
          nextSource = await updateStoredSource(source.id, (current) => ({
            ...current,
            sourcePath,
            updatedAt: new Date().toISOString(),
          }));
        }
      }

      const snapshot = await buildSourceSnapshot(sourcePath, { ...nextSource, sourcePath }, options);
      snapshots.push(snapshot);
      effectiveSources.push({ ...nextSource, sourcePath });
    } catch (error) {
      logServerAction({
        level: "warn",
        layer: "service",
        action: "store.catalog.snapshot",
        status: "error",
        message: `Skipping store source ${source.name}`,
        error,
        meta: {
          sourceId: source.id,
          sourceUrl: source.url,
        },
      });

      const failedSource =
        source.kind === "remote"
          ? await updateStoredSource(source.id, (current) => ({
              ...current,
              status: "error",
              lastError: toSourceErrorMessage(error),
              updatedAt: new Date().toISOString(),
            }))
          : source;

      effectiveSources.push(failedSource);
    }
  }

  return {
    sources: effectiveSources,
    snapshots,
  };
}

function mergeSourceSnapshots(input: {
  sources: StoreCatalogSource[];
  snapshots: SourceSnapshot[];
}): StoreCatalogSnapshot {
  const mergedApps = new Map<string, StoreCatalogTemplate>();
  const suppressedBySource = new Map<string, Set<string>>();
  const mergedCategoryEntries: CasaosCategoryEntry[] = [];
  const officialSnapshot = input.snapshots.find(
    (snapshot) => snapshot.source.id === OFFICIAL_STORE_SOURCE_ID,
  );

  for (const snapshot of input.snapshots) {
    mergedCategoryEntries.push(...snapshot.categoryEntries);

    for (const app of snapshot.apps) {
      const existing = mergedApps.get(app.appId);
      if (!existing) {
        mergedApps.set(app.appId, app);
        continue;
      }

      if (existing.sourceId === app.sourceId) continue;
      const useIncoming = app.sourceKind === "official" && existing.sourceKind !== "official";
      if (useIncoming) mergedApps.set(app.appId, app);
      const suppressedSourceId = useIncoming ? existing.sourceId : app.sourceId;

      if (!suppressedBySource.has(suppressedSourceId)) {
        suppressedBySource.set(suppressedSourceId, new Set());
      }
      suppressedBySource.get(suppressedSourceId)!.add(app.appId);
    }
  }

  const apps = Array.from(mergedApps.values()).sort((left, right) =>
    left.name.localeCompare(right.name),
  );

  const sources = input.sources.map((source) => ({
    ...source,
    suppressedAppIds: Array.from(suppressedBySource.get(source.id) ?? []).sort((a, b) => a.localeCompare(b)),
  }));

  return {
    apps,
    categories: buildCatalogCategories({
      apps,
      categoryEntries: mergedCategoryEntries,
    }),
    featuredAppIds: officialSnapshot?.featuredAppIds ?? [],
    recommendedAppIds: officialSnapshot?.recommendedAppIds ?? [],
    sourcePath: officialSnapshot?.sourcePath ?? input.sources[0]?.sourcePath ?? defaultCatalogPath(),
    sources,
  };
}

export async function bootstrapDefaultCatalog(options?: { forceRefresh?: boolean }) {
  return withServerTiming(
    {
      layer: "service",
      action: "store.catalog.bootstrap",
      meta: { forceRefresh: Boolean(options?.forceRefresh) },
    },
    async () => {
      const configuredPath = await resolveConfiguredCatalogPath();
      const repoPath = await ensureOfficialCatalogRepo(configuredPath);

      if (options?.forceRefresh) {
        catalogCache.delete(OFFICIAL_STORE_SOURCE_ID);
      }

      const sources = await readStoreCatalogSources();
      const official =
        sources.find((source) => source.id === OFFICIAL_STORE_SOURCE_ID) ?? {
          id: OFFICIAL_STORE_SOURCE_ID,
          name: "Homeio Store",
          url: HOMEIO_STORE_REPO_URL,
          kind: "official" as const,
          enabled: true,
          status: "ready" as const,
          sourcePath: repoPath,
          suppressedAppIds: [],
          addedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          lastSyncedAt: new Date().toISOString(),
          lastError: null,
        };
      const snapshot = await buildSourceSnapshot(
        repoPath,
        { ...official, sourcePath: repoPath },
        { bypassCache: options?.forceRefresh },
      );

      return {
        path: repoPath,
        indexedApps: snapshot.apps.length,
      };
    },
  );
}

export async function listStoreCatalogSources() {
  const { sources, snapshots } = await loadEnabledSourceSnapshots();
  return mergeSourceSnapshots({ sources, snapshots }).sources;
}

export async function addStoreCatalogSource(input: { url: string; name?: string }) {
  return withServerTiming(
    {
      layer: "service",
      action: "store.catalog.source.add",
      meta: { url: input.url },
    },
    async () => {
      const parsedUrl = new URL(input.url);
      if (parsedUrl.protocol !== "https:") {
        throw new Error("Store source must use https");
      }

      const sourceId = randomUUID();
      const now = new Date().toISOString();
      const source: StoreCatalogSource = {
        id: sourceId,
        name: normalizeRemoteSourceName(input.url, input.name),
        url: input.url,
        kind: "remote",
        enabled: true,
        status: "syncing",
        sourcePath: resolveRemoteSourceDirectory(sourceId),
        suppressedAppIds: [],
        addedAt: now,
        updatedAt: now,
        lastSyncedAt: null,
        lastError: null,
      };

      await mutateStoreCatalogSources((sources) => {
        if (sources.some((entry) => entry.url === input.url)) {
          throw new Error("Store source already exists");
        }

        return { sources: [...sources, source], result: undefined };
      });

      return refreshStoreCatalogSource(sourceId);
    },
  );
}

export async function refreshStoreCatalogSource(sourceId: string) {
  return withServerTiming(
    {
      layer: "service",
      action: "store.catalog.source.refresh",
      meta: { sourceId },
    },
    async () => {
      const sources = await readStoreCatalogSources();
      const source = sources.find((entry) => entry.id === sourceId);
      if (!source) {
        throw new Error("Store source not found");
      }

      const syncingAt = new Date().toISOString();
      await updateStoredSource(sourceId, (current) => ({
        ...current,
        status: "syncing",
        lastError: null,
        updatedAt: syncingAt,
      }));

      try {
        let sourcePath = source.sourcePath;

        if (source.kind === "official") {
          sourcePath = await ensureOfficialCatalogRepo(source.sourcePath, { forceSync: true });
        } else {
          sourcePath = await downloadRemoteCatalogArchive(source);
        }

        catalogCache.delete(sourceId);
        await buildSourceSnapshot(sourcePath, { ...source, sourcePath }, { bypassCache: true });

        return updateStoredSource(sourceId, (current) => ({
          ...current,
          sourcePath,
          status: "ready",
          lastError: null,
          lastSyncedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }));
      } catch (error) {
        await updateStoredSource(sourceId, (current) => ({
          ...current,
          status: "error",
          lastError: toSourceErrorMessage(error),
          updatedAt: new Date().toISOString(),
        }));

        throw error;
      }
    },
  );
}

export { isStoreSourceClientError };

export async function updateStoreCatalogSource(sourceId: string, input: { enabled: boolean }) {
  if (sourceId === OFFICIAL_STORE_SOURCE_ID && !input.enabled) {
    throw new Error("Official store source cannot be disabled");
  }

  return withServerTiming(
    {
      layer: "service",
      action: "store.catalog.source.update",
      meta: { sourceId, enabled: input.enabled },
    },
    async () =>
      updateStoredSource(sourceId, (current) => ({
        ...current,
        enabled: input.enabled,
        updatedAt: new Date().toISOString(),
      })),
  );
}

export async function removeStoreCatalogSource(sourceId: string) {
  if (sourceId === OFFICIAL_STORE_SOURCE_ID) {
    throw new Error("Official store source cannot be removed");
  }

  return withServerTiming(
    {
      layer: "service",
      action: "store.catalog.source.remove",
      meta: { sourceId },
    },
    async () => {
      const source = await mutateStoreCatalogSources((sources) => {
        const existing = sources.find((entry) => entry.id === sourceId);
        if (!existing) {
          throw new Error("Store source not found");
        }

        return {
          sources: sources.filter((entry) => entry.id !== sourceId),
          result: existing,
        };
      });

      catalogCache.delete(sourceId);
      await rm(resolveRemoteSourceDirectory(sourceId), { recursive: true, force: true });
      // A source migrated from the old official one still points at its git
      // checkout, which lives outside sources/. Only ever inside our own folder.
      if (source.sourcePath.startsWith(resolveStoreCatalogsRoot() + path.sep)) {
        await rm(source.sourcePath, { recursive: true, force: true });
      }

      return source;
    },
  );
}

export async function getStoreCatalogSnapshot(options?: { bypassCache?: boolean }) {
  return withServerTiming(
    {
      level: "debug",
      layer: "service",
      action: "store.catalog.snapshot",
      meta: { bypassCache: Boolean(options?.bypassCache) },
    },
    async () => {
      const { sources, snapshots } = await loadEnabledSourceSnapshots(options);
      return mergeSourceSnapshots({ sources, snapshots });
    },
  );
}

export async function listStoreCatalogTemplates(options?: { bypassCache?: boolean }) {
  const snapshot = await getStoreCatalogSnapshot(options);
  return snapshot.apps;
}

export async function findStoreCatalogTemplateByAppId(appId: string) {
  const apps = await listStoreCatalogTemplates();
  return apps.find((app) => app.appId === appId) ?? null;
}

/**
 * An icon or screenshot of a store source, or null when there is none. The path
 * comes from the URL, so it must match the fixed layout and still resolve inside
 * the source once symlinks are followed: a third-party archive may contain them.
 */
export async function readStoreAsset(sourceId: string, storePath: string) {
  if (!STORE_ASSET_PATTERN.test(storePath)) return null;

  const source = (await readStoreCatalogSources()).find((entry) => entry.id === sourceId);
  if (!source?.enabled) return null;

  try {
    const root = await realpath(source.sourcePath);
    const file = await realpath(path.join(root, storePath));
    if (!file.startsWith(root + path.sep)) return null;

    return {
      bytes: await readFile(file),
      contentType: STORE_ASSET_TYPES[path.extname(file)] ?? "application/octet-stream",
    };
  } catch {
    return null;
  }
}
