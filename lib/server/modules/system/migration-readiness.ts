import "server-only";

import { readFile, realpath, stat, statfs } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { listInstalledStacksFromDb } from "@/lib/server/modules/apps/stacks-repository";
import { listSystemBackups } from "@/lib/server/modules/system/backup-service";
import { resolveStoreAppDataRoot, resolveStoreStacksRoot } from "@/lib/server/storage/data-root";
import type { InstalledStackConfig } from "@/lib/shared/contracts/apps";
import type { MigrationApp, MigrationArchitecture, MigrationReadiness } from "@/lib/shared/contracts/migration-readiness";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function inspectMigrationCompose(source: string, target: MigrationArchitecture): Pick<MigrationApp, "platformCheck" | "platformDeclarations" | "externalStorageReview"> {
  const doc = record(yaml.load(source));
  const services = Object.values(record(doc.services)).map(record);
  if (!services.length) throw new Error("No services");
  const knownPlatforms = new Set<string>();
  let unknown = Boolean(doc.include);
  let mismatch = false;
  let externalStorageReview = Boolean(doc.include || doc.volumes || doc.configs || doc.secrets);
  for (const service of services) {
    // Only literal, recognized platform declarations are exported, not
    // arbitrarily interpolated text or image/private registry names.
    const platform = typeof service.platform === "string" ? /^linux\/(amd64|arm64)(?:\/v[0-9]+)?$/.exec(service.platform) : null;
    if (platform) {
      knownPlatforms.add(platform[0]);
      mismatch ||= platform[1] !== target;
    } else {
      unknown = true;
    }
    unknown ||= Boolean(service.extends || service.build);
    externalStorageReview ||= Boolean(service.volumes || service.volumes_from || service.devices || service.env_file || service.extends || service.configs || service.secrets);
  }
  return { platformDeclarations: [...knownPlatforms].sort(), platformCheck: mismatch ? "mismatch" : unknown ? "unknown" : "matches", externalStorageReview };
}

async function inspectApp(stack: InstalledStackConfig, target: MigrationArchitecture): Promise<MigrationApp> {
  const directory = path.join(stack.appDataRoot ?? resolveStoreAppDataRoot(), stack.appId);
  const managedDataDirectoryPresent = await stat(directory).then((info) => info.isDirectory()).catch(() => false);
  const base: MigrationApp = { appId: stack.appId, managedDataDirectoryPresent, composeAvailable: false, platformDeclarations: [], platformCheck: "unknown", externalStorageReview: true };
  try {
    const root = await realpath(resolveStoreStacksRoot());
    const file = await realpath(stack.composePath);
    const relative = path.relative(root, file);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return base;
    const info = await stat(file);
    if (!info.isFile() || info.size > 1024 * 1024) return base;
    return { ...base, composeAvailable: true, ...inspectMigrationCompose(await readFile(file, "utf8"), target) };
  } catch {
    return base;
  }
}

export async function getMigrationReadiness(target: MigrationArchitecture): Promise<MigrationReadiness> {
  const [stacks, backups, freeBytes] = await Promise.all([
    listInstalledStacksFromDb(),
    listSystemBackups().catch(() => null),
    statfs(resolveStoreAppDataRoot()).then((info) => info.bavail * info.bsize).catch(() => null),
  ]);
  const latest = backups?.find((b) => b.status === "completed");
  // Sequential to avoid opening hundreds of stack files concurrently.
  const apps: MigrationApp[] = [];
  for (const stack of stacks) {
    if (stack.status === "installed") apps.push(await inspectApp(stack, target));
  }
  return {
    sourceArchitecture: os.arch(),
    targetArchitecture: target,
    appDataFreeBytes: freeBytes,
    latestBackup: latest ? { createdAt: latest.createdAt, sizeBytes: latest.sizeBytes, databaseIncluded: latest.dbDumpIncluded } : null,
    backupInventoryAvailable: backups !== null,
    apps,
  };
}
