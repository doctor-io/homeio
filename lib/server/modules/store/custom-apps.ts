import "server-only";

import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import yaml from "js-yaml";
import { db } from "@/lib/server/db/drizzle";
import { customStoreApps } from "@/lib/server/db/schema";
import { withServerTiming } from "@/lib/server/logging/logger";
import { findInstalledStackByAppId } from "@/lib/server/modules/apps/stacks-repository";
import {
  parseComposeContentToApp,
  type AppDefinition,
} from "@/lib/server/modules/store/casaos-compose-mapper";
import {
  analyzeComposeDocument,
  assertComposeAcknowledged,
  type ComposeAnalysis,
} from "@/lib/server/modules/store/compose-validation";
import type { StoreCatalogTemplate } from "@/lib/server/modules/store/catalog";
import { convertDockerRunToCompose } from "@/lib/shared/docker-run";

export { convertDockerRunToCompose };

export type CustomStoreSourceType = "docker-compose" | "docker-run" | "url";

export type CustomStoreTemplate = AppDefinition & {
  isCustom: true;
  sourceType: CustomStoreSourceType;
  composeContent: string;
  sourceText: string;
  sourceUrl: string | null;
  sourceRef: string | null;
  sourceChecksum: string | null;
  lastImportedAt: string | null;
};

export type StoreTemplateSource = StoreCatalogTemplate | CustomStoreTemplate;

type UpsertCustomStoreTemplateInput = {
  name: string;
  iconUrl?: string;
  sourceType: CustomStoreSourceType;
  sourceText: string;
  repositoryUrl?: string;
  /** Where an imported compose file came from. Absent for pasted sources. */
  sourceUrl?: string;
  /** Commit SHA or tag the import was pinned to, when the caller pinned one. */
  sourceRef?: string;
  /**
   * Whether the caller has seen and accepted the host-level access this
   * compose file asks for. Callers pass this deliberately: the pre-existing
   * install route defaults it to true to keep its 1.7 behaviour, while new
   * entry points default to false so a risky file cannot install unseen.
   */
  acknowledgeRisks?: boolean;
};

const CUSTOM_SOURCE_TYPES: CustomStoreSourceType[] = ["docker-compose", "docker-run", "url"];

/**
 * Detects an upstream change between imports without storing the whole body
 * twice. Trims before hashing: the writer used to hash trimmed text while the
 * update check hashed the raw body, so every imported app reported itself as
 * changed. Normalising inside the function keeps the two sides from drifting
 * apart again.
 */
export function checksumSource(sourceText: string) {
  return createHash("sha256").update(sourceText.trim()).digest("hex");
}

type ComposeLike = {
  name?: unknown;
  services?: Record<string, Record<string, unknown>>;
  [key: string]: unknown;
};

function normalize(value: string | undefined) {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function slugify(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function parseComposeDocument(content: string) {
  const parsed = yaml.load(content) as ComposeLike | null;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Docker compose source must be valid YAML");
  }

  if (!parsed.services || typeof parsed.services !== "object" || Array.isArray(parsed.services)) {
    throw new Error("Docker compose source must include a services section");
  }

  return parsed;
}

function parseFirstPublishedPort(service: Record<string, unknown>) {
  const ports = service.ports;
  if (!Array.isArray(ports)) return null;

  for (const entry of ports) {
    if (typeof entry === "string") {
      const [mappingPart] = entry.split("/");
      const segments = mappingPart.split(":").filter(Boolean);
      const published = segments.length >= 2 ? segments[segments.length - 2] : segments[0];
      const parsed = Number.parseInt(published, 10);
      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
        return parsed;
      }
      continue;
    }

    if (!entry || typeof entry !== "object") continue;
    const candidate = entry as { published?: unknown; target?: unknown };
    const published = typeof candidate.published === "number" || typeof candidate.published === "string"
      ? Number.parseInt(String(candidate.published), 10)
      : typeof candidate.target === "number" || typeof candidate.target === "string"
        ? Number.parseInt(String(candidate.target), 10)
        : NaN;
    if (Number.isInteger(published) && published >= 1 && published <= 65535) {
      return published;
    }
  }

  return null;
}

// A plain `labels: { icon: url }` (or `- icon=url`) on the main service, so a custom app needs no x-casaos.
function labelIcon(service: Record<string, unknown>) {
  const labels = service.labels;
  const value = Array.isArray(labels)
    ? labels.find((entry) => typeof entry === "string" && entry.startsWith("icon="))?.slice(5)
    : labels && typeof labels === "object"
      ? (labels as Record<string, unknown>).icon
      : undefined;
  return (typeof value === "string" && normalize(value)) || undefined;
}

function augmentCustomComposeMetadata(input: {
  appId: string;
  name: string;
  iconUrl?: string;
  sourceType: CustomStoreSourceType;
  composeContent: string;
}) {
  const parsed = parseComposeDocument(input.composeContent);
  const services = parsed.services as Record<string, Record<string, unknown>>;
  const existingCasaos =
    parsed["x-casaos"] && typeof parsed["x-casaos"] === "object" && !Array.isArray(parsed["x-casaos"])
      ? (parsed["x-casaos"] as Record<string, unknown>)
      : {};

  const serviceNames = Object.keys(services);
  const mainService =
    typeof existingCasaos.main === "string" && services[existingCasaos.main]
      ? existingCasaos.main
      : serviceNames[0] ?? "app";
  const detectedPort = parseFirstPublishedPort(services[mainService] ?? {});

  parsed.name = typeof parsed.name === "string" && parsed.name.trim().length > 0 ? parsed.name : input.appId;
  parsed["x-casaos"] = {
    ...existingCasaos,
    main: mainService,
    title:
      existingCasaos.title && typeof existingCasaos.title === "object"
        ? existingCasaos.title
        : { en_us: input.name },
    icon:
      typeof existingCasaos.icon === "string" && existingCasaos.icon.trim().length > 0
        ? existingCasaos.icon
        : normalize(input.iconUrl) ?? labelIcon(services[mainService] ?? {}),
    category:
      typeof existingCasaos.category === "string" && existingCasaos.category.trim().length > 0
        ? existingCasaos.category
        : "Custom",
    description:
      existingCasaos.description && typeof existingCasaos.description === "object"
        ? existingCasaos.description
        : {
            en_us:
              input.sourceType === "docker-run"
                ? "Custom app installed from docker run"
                : input.sourceType === "url"
                  ? "Custom app imported from a compose URL"
                  : "Custom app installed from docker compose",
          },
    tips:
      existingCasaos.tips && typeof existingCasaos.tips === "object"
        ? existingCasaos.tips
        : {
            before_install: {
              en_us: "Managed as a custom CasaOS compose app.",
            },
          },
    scheme:
      typeof existingCasaos.scheme === "string" && existingCasaos.scheme.trim().length > 0
        ? existingCasaos.scheme
        : "http",
    index:
      typeof existingCasaos.index === "string" && existingCasaos.index.trim().length > 0
        ? existingCasaos.index
        : "/",
    port_map:
      existingCasaos.port_map ?? (detectedPort !== null ? String(detectedPort) : undefined),
  };

  return yaml.dump(parsed, {
    lineWidth: -1,
    noRefs: true,
    sortKeys: false,
  });
}

function mapRow(row: typeof customStoreApps.$inferSelect): CustomStoreTemplate {
  const sourceType = CUSTOM_SOURCE_TYPES.includes(row.sourceType as CustomStoreSourceType)
    ? (row.sourceType as CustomStoreSourceType)
    : "docker-compose";
  const virtualComposePath = path.join(process.cwd(), "custom", row.appId, "docker-compose.yml");
  const parsed = parseComposeContentToApp(virtualComposePath, row.composeContent);

  return {
    ...parsed,
    repositoryUrl: row.repositoryUrl ?? "custom://local",
    stackFile: `custom/${row.appId}/docker-compose.yml`,
    isCustom: true,
    sourceType,
    composeContent: row.composeContent,
    sourceText: row.sourceText,
    sourceUrl: row.sourceUrl ?? null,
    sourceRef: row.sourceRef ?? null,
    sourceChecksum: row.sourceChecksum ?? null,
    lastImportedAt: row.lastImportedAt?.toISOString() ?? null,
  };
}

async function hasCustomStoreAppsTable() {
  const check = await db.execute<{ table_exists: string | null }>(
    sql`SELECT to_regclass('public.custom_store_apps') AS table_exists`,
  );
  return Boolean(check.rows[0]?.table_exists);
}

function normalizeComposeContent(input: {
  sourceType: CustomStoreSourceType;
  sourceText: string;
  fallbackServiceName: string;
}) {
  const sourceText = input.sourceText.trim();
  if (!sourceText) {
    throw new Error("Custom app source cannot be empty");
  }

  if (input.sourceType === "docker-run") {
    return convertDockerRunToCompose(sourceText, input.fallbackServiceName);
  }

  // "url" carries the fetched document, so it validates as compose like a
  // pasted one — the difference is provenance, not format. Going through the
  // analyzer rather than a bare parse means the caller gets "Unexpected
  // top-level keys: sevices" instead of a generic failure.
  analyzeComposeDocument(sourceText);
  return sourceText;
}

export function isCustomStoreTemplate(template: StoreTemplateSource): template is CustomStoreTemplate {
  return "isCustom" in template && template.isCustom === true;
}

export async function listCustomStoreTemplates() {
  return withServerTiming(
    {
      level: "debug",
      layer: "service",
      action: "store.customApps.list",
    },
    async () => {
      if (!(await hasCustomStoreAppsTable())) return [];

      const rows = await db
        .select()
        .from(customStoreApps)
        .orderBy(desc(customStoreApps.updatedAt));

      return rows.map(mapRow);
    },
  );
}

/**
 * The row behind a store id. The store lists a custom app under its compose
 * `name:` when the file has one, which differs from the row's own
 * `custom-<slug>` key: matching only the key made Get, Remove and Check source
 * answer "Custom app not found" for such apps.
 */
async function findRow(appId: string) {
  const [row] = await db
    .select()
    .from(customStoreApps)
    .where(eq(customStoreApps.appId, appId))
    .limit(1);
  if (row) return row;

  const rows = await db.select().from(customStoreApps);
  return rows.find((candidate) => mapRow(candidate).appId === appId) ?? null;
}

export async function findCustomStoreTemplateByAppId(appId: string) {
  return withServerTiming(
    {
      level: "debug",
      layer: "service",
      action: "store.customApps.findById",
      meta: { appId },
    },
    async () => {
      if (!(await hasCustomStoreAppsTable())) return null;

      const row = await findRow(appId);
      return row ? mapRow(row) : null;
    },
  );
}

export async function upsertCustomStoreTemplate(input: UpsertCustomStoreTemplateInput) {
  return withServerTiming(
    {
      layer: "service",
      action: "store.customApps.upsert",
      meta: { sourceType: input.sourceType },
    },
    async () => {
      if (!(await hasCustomStoreAppsTable())) {
        throw new Error("custom_store_apps table is missing. Run `npm run db:init`.");
      }

      const name = input.name.trim();
      if (!name) {
        throw new Error("Custom app name is required");
      }

      const slug = slugify(name);
      const appId = slug ? `custom-${slug}` : `custom-${randomUUID().slice(0, 8)}`;
      const composeContent = normalizeComposeContent({
        sourceType: input.sourceType,
        sourceText: input.sourceText,
        fallbackServiceName: name,
      });

      // Validate before anything is written: a file that cannot work, or that
      // quietly asks for the host, must not reach the database or the disk.
      const analysis: ComposeAnalysis = analyzeComposeDocument(composeContent);
      assertComposeAcknowledged(analysis, input.acknowledgeRisks === true);
      // Provenance is recorded only for imports. Re-saving a pasted app must
      // not invent a source URL, and must not leave a stale one behind either.
      const sourceUrl = normalize(input.sourceUrl);
      const importOrigin = sourceUrl
        ? {
            sourceUrl,
            sourceRef: normalize(input.sourceRef),
            sourceChecksum: checksumSource(input.sourceText),
            lastImportedAt: new Date(),
          }
        : { sourceUrl: null, sourceRef: null, sourceChecksum: null, lastImportedAt: null };

      const casaosComposeContent = augmentCustomComposeMetadata({
        appId,
        name,
        iconUrl: input.iconUrl,
        sourceType: input.sourceType,
        composeContent,
      });

      const rows = await db
        .insert(customStoreApps)
        .values({
          appId,
          name,
          iconUrl: normalize(input.iconUrl),
          webUiUrl: null,
          sourceType: input.sourceType,
          sourceText: input.sourceText.trim(),
          composeContent: casaosComposeContent,
          repositoryUrl: normalize(input.repositoryUrl),
          sourceUrl: importOrigin.sourceUrl,
          sourceRef: importOrigin.sourceRef,
          sourceChecksum: importOrigin.sourceChecksum,
          lastImportedAt: importOrigin.lastImportedAt,
          updatedAt: sql`NOW()`,
        })
        .onConflictDoUpdate({
          target: customStoreApps.appId,
          set: {
            name,
            iconUrl: normalize(input.iconUrl),
            webUiUrl: null,
            sourceType: input.sourceType,
            sourceText: input.sourceText.trim(),
            composeContent: casaosComposeContent,
            repositoryUrl: normalize(input.repositoryUrl),
            sourceUrl: importOrigin.sourceUrl,
            sourceRef: importOrigin.sourceRef,
            sourceChecksum: importOrigin.sourceChecksum,
            lastImportedAt: importOrigin.lastImportedAt,
            updatedAt: sql`NOW()`,
          },
        })
        .returning();

      return mapRow(rows[0]);
    },
  );
}

/**
 * Forget a custom app definition. Trial-and-error compose pastes pile up in the
 * Custom tab with no way out (#35).
 *
 * The stack has to be uninstalled first: the definition is what redeploys and
 * updates read from, so dropping it under a running app would strand it.
 */
export async function deleteCustomStoreTemplate(appId: string) {
  return withServerTiming(
    {
      layer: "service",
      action: "store.customApps.delete",
      meta: { appId },
    },
    async () => {
      if (!(await hasCustomStoreAppsTable())) {
        throw new Error("Custom app not found");
      }

      const row = await findRow(appId);
      if (!row) {
        throw new Error("Custom app not found");
      }

      // Installs are keyed by the store id, not the row key.
      const installed = await findInstalledStackByAppId(mapRow(row).appId);
      if (installed && installed.status !== "not_installed") {
        throw new Error("Uninstall this app before removing its custom definition");
      }

      const rows = await db
        .delete(customStoreApps)
        .where(eq(customStoreApps.appId, row.appId))
        .returning();

      if (rows.length === 0) {
        throw new Error("Custom app not found");
      }

      return mapRow(rows[0]);
    },
  );
}

/**
 * Writes the checksum of an import that never had one.
 *
 * Rows created before C1 carry `sourceChecksum: null`, and the upstream check
 * compared against that — so it answered "changed" on every read and never
 * wrote anything back. The row could not stop claiming an update. Recording
 * what the stored source hashes to turns it into an ordinary row.
 *
 * Deliberately narrow: it only fills a null, never overwrites a real checksum,
 * so it cannot quietly mark a genuine upstream change as already seen.
 */
export async function backfillCustomStoreChecksum(appId: string, checksum: string) {
  if (!(await hasCustomStoreAppsTable())) return;

  await db
    .update(customStoreApps)
    .set({ sourceChecksum: checksum })
    .where(and(eq(customStoreApps.appId, appId), isNull(customStoreApps.sourceChecksum)));
}
