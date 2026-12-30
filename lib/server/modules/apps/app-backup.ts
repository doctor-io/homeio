import "server-only";

import { constants, createReadStream } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Writable } from "node:stream";
import { createGunzip } from "node:zlib";
import yaml from "js-yaml";
import { findInstalledStackByAppId } from "./stacks-repository";
import { withAppHeld } from "./operations";
import { resolveManagedBackupRoot, withBackupLock } from "@/lib/server/modules/system/backup-service";
import { resolveStoreAppDataRoot, resolveStoreStacksRoot } from "@/lib/server/storage/data-root";
import { dockerCall } from "@/lib/server/modules/docker/engine";
import { createColdAppArchive } from "@/lib/server/platform/backup";
import { isContainerRuntime } from "@/lib/server/modules/system/update-service";
import { logServerAction } from "@/lib/server/logging/logger";
import type { AppBackup } from "@/lib/shared/contracts/app-backup";

const APP_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const BACKUP_ID = /^app-[0-9a-f-]{36}$/;

export class AppBackupError extends Error {}

function inside(parent: string, candidate: string) {
  const relative = path.relative(parent, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function overlaps(a: string, b: string) { return inside(a, b) || inside(b, a); }

async function archiveDir(appId: string, create = false) {
  if (!APP_ID.test(appId)) throw new AppBackupError("Unsupported app ID");
  const root = resolveManagedBackupRoot();
  if (create) await mkdir(root, { recursive: true });
  const actualRoot = await realpath(root);
  const parent = path.join(actualRoot, "app-backups");
  const dir = path.join(parent, appId);
  for (const folder of [parent, dir]) {
    if (create) await mkdir(folder, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
    const info = await lstat(folder);
    if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o077) !== 0) throw new AppBackupError("App backup directory is not private");
  }
  return dir;
}

type Mount = { Type: string; Source: string; Destination: string };
type Container = { Id: string; State: string; Labels?: Record<string, string>; Mounts?: Mount[] };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Limited to local, explicit bind mounts of the app's own data. No build,
 * include, profiles, external file dependencies or anonymous/named volumes. */
export function declaredMounts(raw: string, appId: string, dataDir: string) {
  const document = record(yaml.load(raw));
  const services = new Map<string, Mount[]>();
  if (document.include || document.configs || document.secrets) throw new AppBackupError("External Compose files are not supported");
  for (const [name, value] of Object.entries(record(document.services))) {
    const service = record(value);
    if (service.extends || service.build || service.env_file || service.volumes_from || service.configs || service.secrets || service.profiles || service.tmpfs) {
      throw new AppBackupError("This Compose definition needs a separate backup");
    }
    const volumes = service.volumes;
    if (volumes !== undefined && !Array.isArray(volumes)) throw new AppBackupError("Unsupported volume declaration");
    const mounts = (Array.isArray(volumes) ? volumes : []).map((volume: unknown): Mount => {
      const spec = typeof volume === "string" ? volume.split(":") : [];
      const long = record(volume);
      const source = typeof volume === "string" ? spec[0] : long.type === "bind" ? long.source : null;
      const target = typeof volume === "string" ? spec[1] : long.target;
      if (typeof source !== "string" || typeof target !== "string" || !target.startsWith("/")) throw new AppBackupError("Named or anonymous volumes are not supported");
      const resolved = source.replace(/\$\{AppID\}|\$AppID\b/g, appId);
      if (!path.isAbsolute(resolved) || resolved.includes("$") || !inside(dataDir, path.resolve(resolved))) throw new AppBackupError("External or unresolved mounts require a separate backup");
      return { Type: "bind", Source: path.resolve(resolved), Destination: target };
    });
    services.set(name, mounts);
  }
  if (!services.size) throw new AppBackupError("No Compose services found");
  return services;
}

export async function validateColdContainers(containers: Container[], project: string, composePath: string, dataDir: string, declarations: Map<string, Mount[]>) {
  const own = containers.filter((c) => c.Labels?.["com.docker.compose.project"] === project);
  const seen = new Set<string>();
  for (const container of own) {
    const service = container.Labels?.["com.docker.compose.service"] ?? "";
    const expected = declarations.get(service);
    if (!expected || container.Labels?.["com.docker.compose.project.config_files"] !== composePath || !Array.isArray(container.Mounts)) throw new AppBackupError("Container ownership or configuration is ambiguous");
    if (container.State !== "exited" && container.State !== "created") throw new AppBackupError("Stop the entire app before backing it up");
    if (container.Mounts.length !== expected.length) throw new AppBackupError("Runtime mounts do not match supported Compose mounts");
    for (const mount of container.Mounts) {
      if (mount.Type !== "bind" || !expected.some((entry) => entry.Destination === mount.Destination && entry.Source === path.resolve(mount.Source))) throw new AppBackupError("Runtime mount is not covered by the app backup");
      if (!inside(dataDir, await realpath(mount.Source))) throw new AppBackupError("Mount resolves outside the app data directory");
    }
    seen.add(service);
  }
  if (seen.size !== declarations.size) throw new AppBackupError("All declared services must have stopped containers");
  await ensureNoSharedWriters(containers.filter((c) => !own.includes(c)), dataDir);
}

// Other running containers may be writing this folder or an ancestor.
async function ensureNoSharedWriters(containers: Container[], dataDir: string) {
  for (const container of containers.filter((c) => !["exited", "created", "dead"].includes(c.State))) {
    if (!Array.isArray(container.Mounts)) throw new AppBackupError("Cannot verify other containers' storage");
    for (const mount of container.Mounts) {
      if (mount.Type === "bind" && (overlaps(dataDir, path.resolve(mount.Source)) || overlaps(dataDir, await realpath(mount.Source).catch(() => path.resolve(mount.Source))))) throw new AppBackupError("Another running container shares this app's data");
    }
  }
}

async function containers(): Promise<Container[]> {
  const response = await dockerCall("/containers/json?all=true", { timeoutMs: 10_000 });
  if (response.statusCode !== 200) throw new AppBackupError("Docker state is unavailable");
  const parsed = JSON.parse(response.body);
  if (!Array.isArray(parsed)) throw new AppBackupError("Docker state is unavailable");
  return parsed;
}

async function checkedSources(appId: string) {
  const stack = await findInstalledStackByAppId(appId);
  if (!stack || stack.status !== "installed") throw new AppBackupError("Installed app not found");
  const stackDir = path.join(await realpath(resolveStoreStacksRoot()), appId);
  const dataRoot = await realpath(stack.appDataRoot ?? resolveStoreAppDataRoot());
  const dataDir = path.join(dataRoot, appId);
  if (await realpath(stackDir) !== stackDir || await realpath(dataDir) !== dataDir ||
      overlaps(stackDir, dataDir) || overlaps(dataDir, await realpath(resolveManagedBackupRoot())) || overlaps(stackDir, await realpath(resolveManagedBackupRoot()))) throw new AppBackupError("Unsupported app storage location");
  const composePath = path.join(stackDir, "docker-compose.yml");
  if (await realpath(stack.composePath) !== composePath) throw new AppBackupError("Unsupported Compose location");
  for (const file of [composePath, path.join(stackDir, ".env")]) {
    const info = await lstat(file);
    if (!info.isFile() || info.size > 1024 * 1024) throw new AppBackupError("Compose or environment file is unavailable");
  }
  if (!(await lstat(dataDir)).isDirectory()) throw new AppBackupError("Managed app data folder is unavailable");
  // tar must not silently skip nested mounts that require their own backup.
  const mountInfo = await readFile("/proc/self/mountinfo", "utf8");
  const mounts = mountInfo.split("\n").map((line) => (line.split(" ")[4] ?? "").replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8))));
  if (mounts.some((mount) => mount && mount !== dataDir && inside(dataDir, mount))) throw new AppBackupError("Nested mounts require a separate backup");
  const declarations = declaredMounts(await readFile(composePath, "utf8"), appId, dataDir);
  return { stack, stackDir, dataRoot, dataDir, composePath, declarations };
}

async function verifyGzip(file: string) {
  await pipeline(createReadStream(file), createGunzip(), new Writable({ write(_chunk, _encoding, callback) { callback(); } }));
}

export async function runAppBackup(appId: string): Promise<AppBackup> {
  if (!APP_ID.test(appId)) throw new AppBackupError("Unsupported app ID");
  if (process.platform !== "linux" || isContainerRuntime()) throw new AppBackupError("App backups currently require a native Linux install");
  return withBackupLock(() => withAppHeld(appId, async () => {
    const source = await checkedSources(appId);
    const check = async () => validateColdContainers(await containers(), source.stack.stackName, source.composePath, source.dataDir, source.declarations);
    await check();
    const dir = await archiveDir(appId, true);
    // RecoverInterruptedBackup already removes abandoned .tmp-* under the full backup root.
    const work = await mkdtemp(path.join(await realpath(resolveManagedBackupRoot()), ".tmp-app-"));
    const id = "app-" + randomUUID();
    const partial = path.join(work, "archive.tar.gz");
    try {
      await createColdAppArchive(partial, source.stackDir, source.dataRoot, appId);
      await check();
      await verifyGzip(partial);
      await chmod(partial, 0o600);
      const info = await stat(partial);
      await rename(partial, path.join(dir, id + ".tar.gz"));
      return { id, createdAt: info.mtime.toISOString(), sizeBytes: info.size };
    } finally {
      await rm(work, { recursive: true, force: true }).catch(() => {
        logServerAction({ level: "warn", layer: "system", action: "apps.backup.cleanup", message: "Could not clean up unfinished app backup" });
      });
    }
  }, 1000));
}

export async function listAppBackups(appId: string): Promise<AppBackup[]> {
  try {
    const dir = await archiveDir(appId);
    const entries = await readdir(dir);
    const backups: AppBackup[] = [];
    for (const entry of entries) {
      const id = entry.replace(/\.tar\.gz$/, "");
      if (entry !== id + ".tar.gz" || !BACKUP_ID.test(id)) continue;
      const info = await lstat(path.join(dir, entry));
      if (info.isFile() && (info.mode & 0o077) === 0) backups.push({ id, createdAt: info.mtime.toISOString(), sizeBytes: info.size });
    }
    return backups.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function openAppBackup(appId: string, id: string) {
  if (!BACKUP_ID.test(id)) throw new AppBackupError("Invalid backup ID");
  const file = path.join(await archiveDir(appId), id + ".tar.gz");
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || (info.mode & 0o077) !== 0) throw new AppBackupError("Invalid backup");
    return { stream: handle.createReadStream(), size: info.size };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
