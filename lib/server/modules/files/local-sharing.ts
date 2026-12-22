import "server-only";

import { randomUUID } from "node:crypto";
import { access, lstat, mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { logServerAction } from "@/lib/server/logging/logger";
import * as sharing from "@/lib/server/platform/sharing";
import * as systemd from "@/lib/server/platform/systemd";
import { letShareLoginsWrite } from "@/lib/server/modules/files/samba-login";
import { isCommandMissing } from "@/lib/server/platform/process";
import {
  deleteLocalShareFromDb,
  getLocalShareBySourcePathFromDb,
  getLocalShareFromDb,
  insertLocalShareInDb,
  listLocalSharesFromDb,
  type LocalShareRecord,
} from "@/lib/server/modules/files/local-shares-repository";
import {
  FilesPathError,
  resolvePathWithinFilesRoot,
} from "@/lib/server/modules/files/path-resolver";
import type {
  CreateLocalFolderShareRequest,
  FileServiceErrorCode,
  LocalFolderShareStatus,
} from "@/lib/shared/contracts/files";
import { writeFileAtomic } from "@/lib/server/storage/write-file-atomic";

const PG_UNIQUE_VIOLATION = "23505";
const SHARE_NAME_UNIQUE_CONSTRAINT = "files_local_shares_share_name_idx";
const SOURCE_PATH_UNIQUE_CONSTRAINT = "files_local_shares_source_path_idx";
const SHARED_PATH_UNIQUE_CONSTRAINT = "files_local_shares_shared_path_idx";

type OperationLock = {
  waiters: Array<() => void>;
};

const operationLocks = new Map<string, OperationLock>();

export class LocalSharingError extends Error {
  readonly code: FileServiceErrorCode;
  readonly statusCode: number;

  constructor(
    message: string,
    options?: {
      code?: FileServiceErrorCode;
      statusCode?: number;
      cause?: unknown;
    },
  ) {
    super(message, {
      cause: options?.cause,
    });
    this.name = "LocalSharingError";
    this.code = options?.code ?? "internal_error";
    this.statusCode = options?.statusCode ?? 500;
  }
}

function sanitizeShareName(input: string, fallback: string) {
  const sanitized = input
    .trim()
    // Bounded first: the trailing [-_]+$ is quadratic on long dash runs.
    .slice(0, 256)
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 48);
  if (sanitized.length > 0) {
    return sanitized;
  }

  const fallbackSanitized = fallback
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 48);
  return fallbackSanitized.length > 0 ? fallbackSanitized : "shared-folder";
}

function withSuffix(baseName: string, attempt: number) {
  if (attempt <= 0) {
    return baseName;
  }
  return sanitizeShareName(`${baseName}-${attempt + 1}`, baseName);
}


async function isMountPoint(absolutePath: string) {
  try {
    if (!(await sharing.isMountPoint(absolutePath))) {
      throw new Error("not a mount point");
    }
    return true;
  } catch {
    return false;
  }
}

const USERSHARES = "/var/lib/samba/usershares";

async function isUsersharePresent(shareName: string) {
  // The file first: for 20 s after smbd starts, `net usershare info` hangs on
  // a share that exists, and every folder looked unshared.
  const hasFile = await access(path.join(USERSHARES, shareName.toLowerCase())).then(() => true, () => false);
  if (hasFile) return true;
  try {
    // Samba 4.17 (Debian 12) exits 0 for a missing share too, with no output:
    // trusting the exit code skipped every `usershare add`.
    const { stdout } = await sharing.netUsershare(["info", shareName]);
    return stdout.trim().startsWith("[");
  } catch {
    return false;
  }
}

function errorText(error: unknown) {
  const maybe = error as {
    message?: string;
    stderr?: string | Buffer;
  };
  const stderr =
    typeof maybe.stderr === "string"
      ? maybe.stderr
      : Buffer.isBuffer(maybe.stderr)
        ? maybe.stderr.toString("utf8")
        : "";
  return `${maybe.message ?? ""}\n${stderr}`.toLowerCase();
}

/** Delegates to the platform, which owns the error type. */
function isCommandUnavailableError(error: unknown) {
  return isCommandMissing(error);
}

function isPermissionError(error: unknown) {
  const maybe = error as NodeJS.ErrnoException;
  if (maybe?.code === "EACCES" || maybe?.code === "EPERM") {
    return true;
  }
  const text = errorText(error);
  return (
    text.includes("permission denied") ||
    text.includes("access denied") ||
    text.includes("operation not permitted")
  );
}

function isUsershareMissingError(error: unknown) {
  const text = errorText(error);
  return (
    text.includes("does not exist") ||
    text.includes("not found") ||
    text.includes("unknown service") ||
    text.includes("no such file")
  );
}

function isMountMissingError(error: unknown) {
  const text = errorText(error);
  return (
    text.includes("not mounted") ||
    text.includes("is not mounted") ||
    text.includes("no mount point specified") ||
    text.includes("no such file") ||
    text.includes("not found")
  );
}

function isMountBusyError(error: unknown) {
  const text = errorText(error);
  return text.includes("target is busy") || text.includes("device or resource busy");
}

function isPathCleanupNotRequiredError(error: unknown) {
  if (!(error instanceof FilesPathError)) {
    return false;
  }

  return (
    error.code === "not_found" ||
    error.code === "invalid_path" ||
    error.code === "path_outside_root"
  );
}

type ConstraintConflict = "share_name" | "source_path" | "shared_path" | null;

function getUniqueConflict(error: unknown): ConstraintConflict {
  // Drizzle wraps the driver's error in a DrizzleQueryError: the Postgres code is on its cause.
  const raw = error as { code?: unknown; cause?: unknown } | null;
  const maybe = (raw && raw.code === undefined && raw.cause ? raw.cause : error) as {
    code?: unknown;
    constraint?: unknown;
    detail?: unknown;
    message?: unknown;
  };
  if (maybe?.code !== PG_UNIQUE_VIOLATION) {
    return null;
  }

  const constraint =
    typeof maybe.constraint === "string" ? maybe.constraint : "";
  const detail = typeof maybe.detail === "string" ? maybe.detail : "";
  const message = typeof maybe.message === "string" ? maybe.message : "";
  const combined = `${constraint}\n${detail}\n${message}`.toLowerCase();

  if (
    combined.includes(SOURCE_PATH_UNIQUE_CONSTRAINT) ||
    combined.includes("source_path")
  ) {
    return "source_path";
  }
  if (
    combined.includes(SHARE_NAME_UNIQUE_CONSTRAINT) ||
    combined.includes("share_name")
  ) {
    return "share_name";
  }
  if (
    combined.includes(SHARED_PATH_UNIQUE_CONSTRAINT) ||
    combined.includes("shared_path")
  ) {
    return "shared_path";
  }
  return null;
}

async function acquireOperationLock(key: string) {
  const existing = operationLocks.get(key);
  if (!existing) {
    operationLocks.set(key, {
      waiters: [],
    });
    return;
  }

  await new Promise<void>((resolve) => {
    existing.waiters.push(resolve);
  });
}

function releaseOperationLock(key: string) {
  const state = operationLocks.get(key);
  if (!state) return;

  const next = state.waiters.shift();
  if (next) {
    next();
    return;
  }

  operationLocks.delete(key);
}

async function withOperationLock<T>(key: string, operation: () => Promise<T>) {
  await acquireOperationLock(key);
  try {
    return await operation();
  } finally {
    releaseOperationLock(key);
  }
}

function toShareStatus(
  record: LocalShareRecord,
  state: { isMounted: boolean; isExported: boolean },
): LocalFolderShareStatus {
  return {
    id: record.id,
    shareName: record.shareName,
    sourcePath: record.sourcePath,
    sharedPath: record.sharedPath,
    isMounted: state.isMounted,
    isExported: state.isExported,
  };
}

function mapFsError(
  error: unknown,
  fallbackMessage: string,
  failureCode: "mount_failed" | "unmount_failed",
) {
  if (error instanceof LocalSharingError) return error;
  if (error instanceof FilesPathError) {
    return new LocalSharingError(error.message, {
      code: error.code,
      statusCode: error.statusCode,
      cause: error,
    });
  }

  const uniqueConflict = getUniqueConflict(error);
  if (uniqueConflict === "source_path") {
    return new LocalSharingError("Folder is already shared", {
      code: "share_exists",
      statusCode: 409,
      cause: error,
    });
  }

  const nodeError = error as NodeJS.ErrnoException;
  if (isCommandUnavailableError(error)) {
    return new LocalSharingError(
      "Required sharing command is unavailable on this server",
      {
        code: failureCode,
        statusCode: 500,
        cause: error,
      },
    );
  }
  if (isPermissionError(error)) {
    const deniedPath =
      typeof nodeError.path === "string" ? nodeError.path : undefined;
    return new LocalSharingError(
      `Permission denied${deniedPath ? `: ${deniedPath}` : ""}`,
      {
        code: "permission_denied",
        statusCode: 403,
        cause: error,
      },
    );
  }
  if (nodeError?.code === "ENOENT") {
    return new LocalSharingError("File or directory not found", {
      code: "not_found",
      statusCode: 404,
      cause: error,
    });
  }

  return new LocalSharingError(fallbackMessage, {
    code: failureCode,
    statusCode: 500,
    cause: error,
  });
}

async function ensureSharedRoot() {
  const resolved = await resolvePathWithinFilesRoot({
    inputPath: "Shared",
    requiredPrefix: "Shared",
    allowHiddenSegments: false,
    allowMissingLeaf: true,
  });
  await mkdir(resolved.absolutePath, {
    recursive: true,
  });
  return resolved;
}

async function resolveSourcePath(pathInput: string) {
  const resolved = await resolvePathWithinFilesRoot({
    inputPath: pathInput,
    allowHiddenSegments: false,
  });

  if (
    resolved.relativePath === "Shared" ||
    resolved.relativePath.startsWith("Shared/")
  ) {
    throw new LocalSharingError("Cannot share from /Shared", {
      code: "invalid_path",
      statusCode: 400,
    });
  }

  const info = await lstat(resolved.absolutePath);
  if (info.isSymbolicLink()) {
    throw new LocalSharingError("Symlinks are not allowed", {
      code: "symlink_blocked",
      statusCode: 403,
    });
  }
  if (!info.isDirectory()) {
    throw new LocalSharingError("Only folders can be shared", {
      code: "not_a_directory",
      statusCode: 400,
    });
  }

  return resolved;
}

async function resolveExportPath(sharedPath: string) {
  return resolvePathWithinFilesRoot({
    inputPath: sharedPath,
    requiredPrefix: "Shared",
    allowHiddenSegments: false,
    allowMissingLeaf: true,
  });
}

async function ensureShareMounted(sourceAbsolutePath: string, exportAbsolutePath: string) {
  await mkdir(exportAbsolutePath, {
    recursive: true,
  });
  const mounted = await isMountPoint(exportAbsolutePath);
  if (!mounted) {
    await sharing.bindMount(sourceAbsolutePath, exportAbsolutePath);
  }
  // Not awaited: it visits every file, minutes on a big drive, and the share
  // can be read meanwhile. Read-only still beats no share: log and go on.
  void letShareLoginsWrite(sourceAbsolutePath).catch((error) => {
    console.error(`[files] Shared folder stays read-only over SMB: ${error instanceof Error ? error.message : error}`);
  });
}

const SMB_CONF = "/etc/samba/smb.conf";
const SMB_MASKS_MARK = "# Homeio: what one share login creates, the others can change";
const SMB_GUEST_MARK = "# Homeio: a wrong user name is refused, so Windows asks for the Homeio login";
const SMB_USERSHARE_MARK = "# Homeio: folders are shared as user shares";
const SMB_USERSHARE_GUEST_MARK = "# Homeio: shared folders can be read without a login";

/**
 * The [global] settings Homeio owns in smb.conf, added to the file as it is.
 * Done here rather than in install.sh so existing servers get them without a
 * reinstall. Each has its own marker, so a server that has the first gets the
 * second on its own.
 *
 * - Masks: Samba creates files 0744 and folders 0755 by default, which caps the
 *   homeio-share ACL at read: a folder made from one PC could not be changed
 *   from another.
 * - map to guest = Never: Debian's "bad user" turns an unknown name into a
 *   guest. Windows tries its own account first, Samba accepts it as a guest,
 *   Windows 11 then blocks the insecure guest logon and never asks for the
 *   Homeio login. Refused, it asks. Anonymous guests still get read access.
 * - User shares: every share is a `net usershare`. Debian turns them on by
 *   default; other Samba builds (seen on Ubuntu) ship them off, and every
 *   share failed with "usershares are currently disabled".
 * - Guests on user shares: Homeio's are added with guest_ok=y. Debian's file
 *   allows it, Samba's own default does not: on a server that came from CasaOS,
 *   which replaces smb.conf, every share was refused.
 */
export function withHomeioSambaGlobals(conf: string) {
  let next = conf;
  if (!next.includes(SMB_MASKS_MARK)) {
    next = next.replace(
      /^\[global\][ \t]*$/m,
      (line) => `${line}\n   ${SMB_MASKS_MARK}\n   create mask = 0775\n   directory mask = 0775`,
    );
  }
  if (!next.includes(SMB_GUEST_MARK) && /^\[global\][ \t]*$/m.test(next)) {
    // Debian's line comes later in [global] and the last value wins: drop it rather than add a second one.
    next = next
      .replace(/^[ \t]*map[ \t]*to[ \t]*guest[ \t]*=.*(\r?\n)?/gim, "")
      .replace(/^\[global\][ \t]*$/m, (line) => `${line}\n   ${SMB_GUEST_MARK}\n   map to guest = Never`);
  }
  if (!next.includes(SMB_USERSHARE_MARK) && /^\[global\][ \t]*$/m.test(next)) {
    next = next
      .replace(/^[ \t]*usershare[ \t]+(path|max[ \t]+shares)[ \t]*=.*(\r?\n)?/gim, "")
      .replace(
        /^\[global\][ \t]*$/m,
        (line) => `${line}\n   ${SMB_USERSHARE_MARK}\n   usershare path = ${USERSHARES}\n   usershare max shares = 100`,
      );
  }
  if (!next.includes(SMB_USERSHARE_GUEST_MARK) && /^\[global\][ \t]*$/m.test(next)) {
    next = next
      .replace(/^[ \t]*usershare[ \t]+allow[ \t]+guests[ \t]*=.*(\r?\n)?/gim, "")
      .replace(/^\[global\][ \t]*$/m, (line) => `${line}\n   ${SMB_USERSHARE_GUEST_MARK}\n   usershare allow guests = yes`);
  }
  return next;
}

async function ensureSambaGlobals() {
  const conf = await readFile(SMB_CONF, "utf8").catch(() => null);
  if (conf === null) return false;
  // Samba refuses user shares when their folder is missing; Debian's package makes it, others may not.
  await mkdir(USERSHARES, { recursive: true, mode: 0o1770 });
  const next = withHomeioSambaGlobals(conf);
  if (next === conf) return false;
  await writeFileAtomic(SMB_CONF, next);
  return true;
}

/**
 * install.sh disables smbd so Samba only runs once something is shared; this
 * is where it gets turned on. Without it, every share stopped answering on 445
 * at the first reboot.
 */
async function ensureSambaRunning() {
  if (!(await systemd.isAvailable())) return; // Docker: no systemd here
  const globalsChanged = await ensureSambaGlobals();
  await systemd.enable("smbd", { now: true });
  // Not a restart: it cuts the open connections, and smbd needs 20 s to answer after one.
  if (globalsChanged) await systemd.reloadUnit("smbd");
  // wsdd2 only lists the server under Network in Windows; sharing works without it.
  await systemd.enable("wsdd2", { now: true }).catch(() => undefined);
}

async function ensureUsershareExported(shareName: string, exportAbsolutePath: string) {
  const exported = await isUsersharePresent(shareName);
  if (!exported) {
    await sharing.netUsershare([
      "add",
      shareName,
      exportAbsolutePath,
      "Home Server shared folder",
      // Everyone, by SID: smbd has to translate the name, and one that was
      // just started takes 20 s to fail at it, so a server's first share failed.
      "S-1-1-0:F",
      "guest_ok=y",
    ]);
  }
}

async function releaseShareExport(
  record: LocalShareRecord,
  options?: {
    tolerateMissing?: boolean;
  },
) {
  const tolerateMissing = options?.tolerateMissing ?? false;
  let exportResolved: Awaited<ReturnType<typeof resolveExportPath>>;

  try {
    exportResolved = await resolveExportPath(record.sharedPath);
  } catch (error) {
    if (tolerateMissing && isPathCleanupNotRequiredError(error)) {
      return;
    }
    throw error;
  }

  const usershareExists = tolerateMissing
    ? await isUsersharePresent(record.shareName)
    : true;
  const mountExists = tolerateMissing
    ? await isMountPoint(exportResolved.absolutePath)
    : true;
  let usershareDeleteFailed = false;

  if (usershareExists) {
    try {
      await sharing.netUsershare(["delete", record.shareName]);
    } catch (error) {
      if (tolerateMissing && isUsershareMissingError(error)) {
        // Already deleted by an out-of-band cleanup.
      } else if (tolerateMissing && !mountExists && isPermissionError(error)) {
        // If the bind mount is already gone, treat usershare delete permission issues
        // as a stale export entry and keep converging local state.
        usershareDeleteFailed = true;
      } else {
        throw error;
      }
    }
  }

  if (mountExists) {
    try {
      await sharing.unmount(exportResolved.absolutePath);
    } catch (error) {
      if (tolerateMissing && isMountMissingError(error)) {
        // Already unmounted or mount path no longer exists.
      } else if (isMountBusyError(error)) {
        try {
          // Busy bind mounts can require lazy unmount to detach cleanly.
          await sharing.unmount(exportResolved.absolutePath, { lazy: true });
        } catch (lazyError) {
          if (!(tolerateMissing && isMountMissingError(lazyError))) {
            throw lazyError;
          }
        }
      } else {
        throw error;
      }
    }
  }

  // Safety guard: never remove the exported directory while it is still mounted.
  const mountedAfterCleanup = await isMountPoint(exportResolved.absolutePath).catch(
    () => false,
  );
  if (mountedAfterCleanup) {
    throw new Error("Failed to unmount shared folder export");
  }

  try {
    await rm(exportResolved.absolutePath, {
      recursive: true,
      force: true,
    });
  } catch (error) {
    const nodeError = error as NodeJS.ErrnoException;
    if (
      !tolerateMissing ||
      (nodeError?.code !== "ENOENT" && nodeError?.code !== "ENOTDIR")
    ) {
      throw error;
    }
  }

  const sharedRoot = path.dirname(exportResolved.absolutePath);
  try {
    const entries = await readdir(sharedRoot);
    if (entries.length === 0) {
      await rm(sharedRoot, {
        recursive: false,
        force: true,
      });
    }
  } catch {
    // ignored
  }

  if (usershareDeleteFailed) {
    const usershareStillPresent = await isUsersharePresent(record.shareName).catch(
      () => false,
    );
    if (usershareStillPresent) {
      return;
    }
  }
}

async function getShareExportState(record: LocalShareRecord): Promise<{
  isMounted: boolean;
  isExported: boolean;
}> {
  const exportResolved = await resolveExportPath(record.sharedPath);
  const [isMounted, isExported] = await Promise.all([
    isMountPoint(exportResolved.absolutePath),
    isUsersharePresent(record.shareName),
  ]);
  return { isMounted, isExported };
}

async function getShareExportActivity(record: LocalShareRecord) {
  try {
    const state = await getShareExportState(record);
    return {
      active: state.isMounted || state.isExported,
      isMounted: state.isMounted,
      isExported: state.isExported,
      unknown: false,
    };
  } catch (error) {
    if (isPathCleanupNotRequiredError(error)) {
      return {
        active: false,
        isMounted: false,
        isExported: false,
        unknown: false,
      };
    }

    logServerAction({
      level: "warn",
      layer: "service",
      action: "files.local-share.remove.state",
      status: "error",
      message:
        "Unable to verify whether a shared folder export is still active; continuing cleanup",
      meta: {
        shareId: record.id,
        sourcePath: record.sourcePath,
        sharedPath: record.sharedPath,
      },
      error,
    });
    return {
      active: false,
      isMounted: false,
      isExported: false,
      unknown: true,
    };
  }
}

async function reserveLocalShare(
  sourceRelativePath: string,
  preferredName: string,
) {
  const baseName = sanitizeShareName(preferredName, "shared-folder");
  // SMB share names ignore case, the database index does not: "documents" next
  // to "Documents" was the same share to Samba, and unsharing it removed both.
  const taken = new Set((await listLocalSharesFromDb()).map((share) => share.shareName.toLowerCase()));

  for (let attempt = 0; attempt < 500; attempt += 1) {
    const candidateName = withSuffix(baseName, attempt);
    if (taken.has(candidateName.toLowerCase())) continue;
    const candidatePath = path.posix.join("Shared", candidateName);
    try {
      return await insertLocalShareInDb({
        id: randomUUID(),
        shareName: candidateName,
        sourcePath: sourceRelativePath,
        sharedPath: candidatePath,
      });
    } catch (error) {
      const conflict = getUniqueConflict(error);
      if (conflict === "source_path") {
        throw new LocalSharingError("Folder is already shared", {
          code: "share_exists",
          statusCode: 409,
          cause: error,
        });
      }
      if (conflict === "share_name" || conflict === "shared_path") {
        continue;
      }
      throw error;
    }
  }

  throw new LocalSharingError("Unable to allocate a unique share name", {
    code: "share_exists",
    statusCode: 409,
  });
}

async function resolveShareState(
  record: LocalShareRecord,
  caches: {
    mountStateByPath: Map<string, Promise<boolean>>;
    usershareStateByName: Map<string, Promise<boolean>>;
  },
) {
  const exportResolved = await resolveExportPath(record.sharedPath);

  let mountedPromise = caches.mountStateByPath.get(exportResolved.absolutePath);
  if (!mountedPromise) {
    mountedPromise = isMountPoint(exportResolved.absolutePath);
    caches.mountStateByPath.set(exportResolved.absolutePath, mountedPromise);
  }

  let exportedPromise = caches.usershareStateByName.get(record.shareName);
  if (!exportedPromise) {
    exportedPromise = isUsersharePresent(record.shareName);
    caches.usershareStateByName.set(record.shareName, exportedPromise);
  }

  const [isMounted, isExported] = await Promise.all([
    mountedPromise,
    exportedPromise,
  ]);
  return {
    isMounted,
    isExported,
  };
}

export async function listLocalFolderShares(): Promise<LocalFolderShareStatus[]> {
  const records = await listLocalSharesFromDb();
  const caches = {
    mountStateByPath: new Map<string, Promise<boolean>>(),
    usershareStateByName: new Map<string, Promise<boolean>>(),
  };

  return Promise.all(
    records.map(async (record) => {
      const state = await resolveShareState(record, caches);
      return toShareStatus(record, state);
    }),
  );
}

/**
 * After a reboot the bind mounts behind the shares are gone and smbd is off:
 * put both back. One share failing (its drive unplugged) leaves the others.
 */
export async function restoreLocalFolderShares() {
  const records = await listLocalSharesFromDb();
  if (records.length === 0) return;
  await ensureSambaRunning();
  for (const record of records) {
    try {
      const source = await resolveSourcePath(record.sourcePath);
      const exportTarget = await resolveExportPath(record.sharedPath);
      await ensureShareMounted(source.absolutePath, exportTarget.absolutePath);
      await ensureUsershareExported(record.shareName, exportTarget.absolutePath);
    } catch (error) {
      console.error(`[files] Could not restore the share ${record.shareName}:`, error);
    }
  }
}

/**
 * Takes down the network shares mounted at these paths, before their drive is
 * unmounted: a share is a second mount, and keeps the drive in use. They stay
 * saved; restoreLocalFolderShares puts them back.
 */
export async function pauseLocalFolderShares(mountPoints: string[]) {
  for (const record of await listLocalSharesFromDb()) {
    const exportTarget = await resolveExportPath(record.sharedPath).catch(() => null);
    if (!exportTarget || !mountPoints.includes(exportTarget.absolutePath)) continue;
    // Samba first: left on, it would write into the empty folder underneath.
    if (await isUsersharePresent(record.shareName)) await sharing.netUsershare(["delete", record.shareName]);
    // Never lazily: that hides a file still being written on a drive about to be unplugged.
    await sharing.unmount(exportTarget.absolutePath);
  }
}

export async function addLocalFolderShare(
  input: CreateLocalFolderShareRequest,
): Promise<LocalFolderShareStatus> {
  try {
    const source = await resolveSourcePath(input.path);

    return await withOperationLock(`source:${source.relativePath}`, async () => {
      const existingBySource = await getLocalShareBySourcePathFromDb(
        source.relativePath,
      );
      if (existingBySource) {
        throw new LocalSharingError("Folder is already shared", {
          code: "share_exists",
          statusCode: 409,
        });
      }

      await ensureSharedRoot();

      const sourceBaseName = path.posix.basename(source.relativePath || "share");
      const preferredName = sanitizeShareName(
        input.name ?? sourceBaseName,
        sourceBaseName,
      );
      const reserved = await reserveLocalShare(source.relativePath, preferredName);

      try {
        const exportTarget = await resolveExportPath(reserved.sharedPath);
        await ensureShareMounted(source.absolutePath, exportTarget.absolutePath);
        await ensureSambaRunning();
        await ensureUsershareExported(
          reserved.shareName,
          exportTarget.absolutePath,
        );

        return toShareStatus(reserved, {
          isMounted: true,
          isExported: true,
        });
      } catch (error) {
        let rollbackError: unknown | null = null;
        let dbRollbackError: unknown | null = null;
        try {
          await releaseShareExport(reserved, {
            tolerateMissing: true,
          });
        } catch (rollbackFailure) {
          rollbackError = rollbackFailure;
        }
        try {
          await deleteLocalShareFromDb(reserved.id);
        } catch (deleteFailure) {
          dbRollbackError = deleteFailure;
        }

        if (dbRollbackError) {
          throw new LocalSharingError(
            "Failed to share folder and rollback reserved state",
            {
              code: "internal_error",
              statusCode: 500,
              cause: {
                error,
                rollbackError,
                dbRollbackError,
              },
            },
          );
        }

        if (rollbackError) {
          const mappedError = mapFsError(error, "Failed to share folder", "mount_failed");
          if (mappedError.code !== "internal_error") {
            throw mappedError;
          }

          throw new LocalSharingError(
            "Failed to share folder and rollback partial state",
            {
              code: "internal_error",
              statusCode: 500,
              cause: {
                error,
                rollbackError,
              },
            },
          );
        }

        throw error;
      }
    });
  } catch (error) {
    throw mapFsError(error, "Failed to share folder", "mount_failed");
  }
}

export async function removeLocalFolderShare(shareId: string) {
  return withOperationLock(`share:${shareId}`, async () => {
    const record = await getLocalShareFromDb(shareId);
    if (!record) {
      throw new LocalSharingError("Shared folder not found", {
        code: "share_not_found",
        statusCode: 404,
      });
    }

    try {
      await releaseShareExport(record, {
        tolerateMissing: true,
      });
    } catch (error) {
      const mappedError = mapFsError(
        error,
        "Failed to remove shared folder",
        "unmount_failed",
      );
      const tolerateCleanupError =
        mappedError.code === "not_found" ||
        mappedError.code === "invalid_path" ||
        mappedError.code === "path_outside_root";
      if (!tolerateCleanupError) {
        const activity = await getShareExportActivity(record);
        const stillMounted = activity.isMounted;
        if (stillMounted) {
          throw mappedError;
        }
      }

      logServerAction({
        level: "warn",
        layer: "service",
        action: "files.local-share.remove.cleanup",
        status: "error",
        message: "Share cleanup was already complete; removing stale DB record",
        meta: {
          shareId: record.id,
          sourcePath: record.sourcePath,
          sharedPath: record.sharedPath,
          toleratedCode: mappedError.code,
        },
        error,
      });
    }

    await deleteLocalShareFromDb(record.id);

    return {
      removed: true,
      id: record.id,
    };
  });
}
