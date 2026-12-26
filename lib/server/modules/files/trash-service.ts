import "server-only";

import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { assertNothingMountedIn, behindShare, DRIVE_TRASH_FOLDER, driveOf, listTrashDrives, type TrashDrive } from "@/lib/server/modules/files/drive-trash";
import { forgetFavorites } from "@/lib/server/modules/files/favorites";
import { FOLDER_IN_USE, moveEntry, replaceEntry } from "@/lib/server/modules/files/move-entry";
import {
  FilesPathError,
  resolvePathWithinFilesRoot,
  type ResolvedFilesPath,
} from "@/lib/server/modules/files/path-resolver";
import type {
  FileServiceErrorCode,
  TrashRestoreRequest,
  TrashRestoreResponse,
  TrashSummaryResponse,
} from "@/lib/shared/contracts/files";
import {
  deleteTrashEntryFromDb,
  getTrashEntryFromDb,
  listTrashEntriesFromDb,
  upsertTrashEntryInDb,
} from "@/lib/server/modules/files/trash-repository";
import { DRIVE_TRASH_PREFIX, isDriveTrashSegments } from "@/lib/shared/drive-trash";

export class TrashServiceError extends Error {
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
    this.name = "TrashServiceError";
    this.code = options?.code ?? "internal_error";
    this.statusCode = options?.statusCode ?? 500;
  }
}

// From a network share, the Trash is a copy onto the system disk: apps and the database need what this leaves.
const TRASH_KEEPS_FREE_BYTES = 2 * 1024 ** 3;

type CollisionMode = NonNullable<TrashRestoreRequest["collision"]>;

function isHiddenName(name: string) {
  return name.startsWith(".");
}

async function resolvePath(
  inputPath: string,
  options: {
    allowMissingLeaf?: boolean;
  } = {},
) {
  const resolved = await resolvePathWithinFilesRoot({
    inputPath,
    allowHiddenSegments: true,
    allowMissingLeaf: options.allowMissingLeaf ?? false,
  });
  const segments = resolved.segments;
  if (segments.some((segment) => isHiddenName(segment))) {
    throw new TrashServiceError("Hidden files are not allowed", {
      code: "hidden_blocked",
      statusCode: 403,
    });
  }

  return {
    rootPath: resolved.rootPath,
    relativePath: resolved.relativePath,
    absolutePath: resolved.absolutePath,
    segments,
    exists: resolved.exists,
  } satisfies ResolvedFilesPath;
}

function toPosixRelative(rootPath: string, absolutePath: string) {
  return path.relative(rootPath, absolutePath).replaceAll(path.sep, "/");
}

function splitNameAndExtension(name: string) {
  const ext = path.extname(name);
  if (!ext) {
    return {
      base: name,
      extension: "",
    };
  }

  return {
    base: name.slice(0, -ext.length),
    extension: ext,
  };
}

async function pathExists(absolutePath: string) {
  try {
    await lstat(absolutePath);
    return true;
  } catch (error) {
    const nodeError = error as NodeJS.ErrnoException;
    if (nodeError?.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

async function uniquePathFromTarget(targetAbsolutePath: string) {
  if (!(await pathExists(targetAbsolutePath))) {
    return targetAbsolutePath;
  }

  const directory = path.dirname(targetAbsolutePath);
  const name = path.basename(targetAbsolutePath);
  const { base, extension } = splitNameAndExtension(name);

  for (let index = 2; index <= 10_000; index += 1) {
    const candidate = path.join(
      directory,
      `${base} (${index})${extension}`,
    );
    if (!(await pathExists(candidate))) {
      return candidate;
    }
  }

  throw new TrashServiceError("Unable to resolve unique restore path", {
    code: "internal_error",
    statusCode: 500,
  });
}

/** Moves to the first free name there, looking again when another move takes it meanwhile. */
async function moveToFreeName(source: string, target: string, options?: { keepFreeBytes?: number }) {
  for (;;) {
    const free = await uniquePathFromTarget(target);
    try {
      await moveEntry(source, free, options);
      return free;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

async function assertMutationTargetSafe(rootPath: string, relativePath: string) {
  await resolvePathWithinFilesRoot({
    inputPath: relativePath,
    allowHiddenSegments: true,
    allowMissingLeaf: true,
  });
  const absolutePath = path.join(rootPath, relativePath.replaceAll("/", path.sep));
  return absolutePath;
}

function mapFsError(error: unknown, fallbackMessage: string) {
  if (error instanceof TrashServiceError) return error;
  if (error instanceof FilesPathError) {
    return new TrashServiceError(error.message, {
      code: error.code,
      statusCode: error.statusCode,
      cause: error,
    });
  }

  const nodeError = error as NodeJS.ErrnoException;
  if (nodeError?.code === "ENOENT") {
    return new TrashServiceError("File or directory not found", {
      code: "not_found",
      statusCode: 404,
      cause: error,
    });
  }
  if (nodeError?.code === "EEXIST") {
    return new TrashServiceError("Destination already exists", {
      code: "destination_exists",
      statusCode: 409,
      cause: error,
    });
  }
  if (nodeError?.code === "EROFS") {
    return new TrashServiceError("This drive is read-only", {
      code: "permission_denied",
      statusCode: 403,
      cause: error,
    });
  }
  if (nodeError?.code === "EBUSY") {
    return new TrashServiceError(FOLDER_IN_USE, {
      code: "operation_conflict",
      statusCode: 409,
      cause: error,
    });
  }
  if (nodeError?.code === "ENOSPC") {
    return new TrashServiceError("Not enough free space on that disk", {
      code: "no_space",
      statusCode: 507,
      cause: error,
    });
  }
  if (nodeError?.code === "ENOTDIR") {
    return new TrashServiceError("Path is not a directory", {
      code: "not_a_directory",
      statusCode: 400,
      cause: error,
    });
  }
  if (nodeError?.code === "EISDIR") {
    return new TrashServiceError("Path is not a file", {
      code: "not_a_file",
      statusCode: 400,
      cause: error,
    });
  }
  if (nodeError?.code === "EACCES" || nodeError?.code === "EPERM") {
    const deniedPath =
      typeof nodeError.path === "string" ? nodeError.path : undefined;
    return new TrashServiceError(
      `Permission denied${deniedPath ? `: ${deniedPath}` : ""}`,
      {
        code: "permission_denied",
        statusCode: 403,
        cause: error,
      },
    );
  }

  return new TrashServiceError(fallbackMessage, {
    code: "internal_error",
    statusCode: 500,
    cause: error,
  });
}

async function assertTrashPath(pathInput: string) {
  const resolved = await resolvePath(pathInput);
  if (
    resolved.relativePath !== "Trash" &&
    !resolved.relativePath.startsWith("Trash/")
  ) {
    throw new TrashServiceError("Path is not in Trash", {
      code: "invalid_path",
      statusCode: 400,
    });
  }
  return resolved;
}

/** One item in the Trash, not a whole Trash. */
async function assertTrashItem(pathInput: string) {
  const resolved = await assertTrashPath(pathInput);
  if (resolved.segments.length < (isDriveTrashSegments(resolved.segments) ? 3 : 2)) {
    throw new TrashServiceError("Path is not an item in Trash", {
      code: "invalid_path",
      statusCode: 400,
    });
  }
  return resolved;
}

/** The top of the Trash an item is in: the main one, or its drive's. */
function trashFolderPath(segments: string[]) {
  return segments.slice(0, isDriveTrashSegments(segments) ? 2 : 1).join("/");
}

/** The main Trash, then the one of every drive that is connected and has one. */
export async function listTrashFolders(): Promise<ResolvedFilesPath[]> {
  const main = await assertTrashPath("Trash");
  const drives = await listTrashDrives(main.rootPath);
  // Nothing deleted there yet, or a link with that name: not a Trash.
  const onDrives = await Promise.all(drives.map(({ key }) => assertTrashPath(`Trash/${key}`).catch(() => null)));
  return [main, ...onDrives.filter((folder) => folder !== null)];
}

/** Makes the drive's trash folder. False when the drive is too full even for that. */
async function makeDriveTrash(drive: TrashDrive) {
  const folder = path.join(drive.absolutePath, DRIVE_TRASH_FOLDER);
  try {
    await mkdir(folder, { mode: 0o700 });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOSPC") return false;
    if (code !== "EEXIST") throw error;
  }
  return true;
}

async function pruneEmptyAncestors(basePath: string, absolutePath: string) {
  let current = path.dirname(absolutePath);
  const boundary = path.resolve(basePath);

  while (current.startsWith(boundary) && current !== boundary) {
    try {
      const files = await readdir(current);
      if (files.length > 0) return;
      await rm(current, {
        recursive: false,
      });
      current = path.dirname(current);
    } catch (error) {
      const nodeError = error as NodeJS.ErrnoException;
      if (
        nodeError?.code === "ENOTEMPTY" ||
        nodeError?.code === "ENOENT" ||
        nodeError?.code === "ENOTDIR"
      ) {
        return;
      }

      return;
    }
  }
}

export async function moveToTrash(pathInput: string) {
  let source: ResolvedFilesPath;

  try {
    source = await resolvePath(pathInput);
    if (
      source.relativePath === "Trash" ||
      source.relativePath.startsWith("Trash/")
    ) {
      throw new TrashServiceError("Cannot trash items already in Trash", {
        code: "invalid_path",
        statusCode: 400,
      });
    }

    const sourceInfo = await lstat(source.absolutePath);
    if (sourceInfo.isSymbolicLink()) {
      throw new TrashServiceError("Symlinks are not allowed", {
        code: "symlink_blocked",
        statusCode: 403,
      });
    }

    const absoluteSource = await behindShare(source.rootPath, source.absolutePath);
    await assertNothingMountedIn(absoluteSource);
    const drive = driveOf(await listTrashDrives(source.rootPath), absoluteSource);
    const onDrive = drive !== undefined && (await makeDriveTrash(drive));
    const trashRoot = await resolvePath(onDrive ? `Trash/${drive.key}` : "Trash");
    const wanted = path.join(trashRoot.absolutePath, path.basename(absoluteSource));
    const sourceCheck = await resolvePath(source.relativePath);
    if (sourceCheck.absolutePath !== source.absolutePath) {
      throw new TrashServiceError("Source path changed during operation", {
        code: "invalid_path",
        statusCode: 409,
      });
    }
    await assertMutationTargetSafe(source.rootPath, toPosixRelative(source.rootPath, wanted));

    const trashTarget = await moveToFreeName(absoluteSource, wanted, { keepFreeBytes: TRASH_KEEPS_FREE_BYTES }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOSPC") throw error;
      if (onDrive) throw error;
      throw new TrashServiceError("It is too big for the Trash, which is on the system disk. Nothing was deleted. Free some space there, or delete it in smaller parts.", {
        code: "no_space",
        statusCode: 507,
        cause: error,
      });
    });

    // Use the public virtual path (e.g. "Trash/name") rather than the
    // filesystem-relative path (e.g. ".Trash/name") so that DB lookups in
    // restoreFromTrash and deleteFromTrash — which use trashPath.relativePath
    // from the path resolver — always match.
    const trashBasename = path.basename(trashTarget);
    const trashPath = `${trashRoot.relativePath}/${trashBasename}`;
    // Not through the share: it may be gone when the item is put back.
    const originalPath =
      absoluteSource === source.absolutePath ? source.relativePath : toPosixRelative(await realpath(source.rootPath), absoluteSource);
    await upsertTrashEntryInDb({
      id: randomUUID(),
      trashPath,
      originalPath,
      deletedAt: new Date(),
    });

    return {
      trashPath,
      originalPath,
    };
  } catch (error) {
    throw mapFsError(error, "Failed to move item to Trash");
  }
}

export async function restoreFromTrash(
  pathInput: string,
  collisionMode: CollisionMode = "keep-both",
): Promise<TrashRestoreResponse> {
  let trashPath: ResolvedFilesPath;

  try {
    trashPath = await assertTrashItem(pathInput);
    const sourceInfo = await lstat(trashPath.absolutePath);
    if (sourceInfo.isSymbolicLink()) {
      throw new TrashServiceError("Symlinks are not allowed", {
        code: "symlink_blocked",
        statusCode: 403,
      });
    }

    const entry = await getTrashEntryFromDb(trashPath.relativePath);
    // A drive keeps its Trash through a reinstall, the record is lost with the old database: back to the top of the drive.
    const originalPath =
      entry?.originalPath ??
      (isDriveTrashSegments(trashPath.segments)
        ? [...trashPath.segments[1]!.slice(DRIVE_TRASH_PREFIX.length).split(":"), ...trashPath.segments.slice(2)].join("/")
        : null);
    if (!originalPath) {
      throw new TrashServiceError("Trash metadata missing", {
        code: "trash_meta_missing",
        statusCode: 404,
      });
    }

    const restoreTarget = await resolvePath(originalPath, {
      allowMissingLeaf: true,
    });
    await mkdir(path.dirname(restoreTarget.absolutePath), {
      recursive: true,
    });

    let replacing = false;
    const destinationAbsolutePath = restoreTarget.absolutePath;
    const destinationExists = await pathExists(destinationAbsolutePath);
    if (destinationExists) {
      if (collisionMode === "fail") {
        throw new TrashServiceError("Destination already exists", {
          code: "destination_exists",
          statusCode: 409,
        });
      }
      if (collisionMode === "replace") {
        const destinationRelativePath = toPosixRelative(
          trashPath.rootPath,
          destinationAbsolutePath,
        );
        await assertMutationTargetSafe(
          trashPath.rootPath,
          destinationRelativePath,
        );
        replacing = true;
      }
    }

    let sourceAbsolutePath = trashPath.absolutePath;
    try {
      const sourceCheck = await resolvePath(trashPath.relativePath);
      if (sourceCheck.absolutePath !== trashPath.absolutePath) {
        throw new TrashServiceError("Source path changed during operation", {
          code: "invalid_path",
          statusCode: 409,
        });
      }
      sourceAbsolutePath = sourceCheck.absolutePath;
    } catch (error) {
      const mappedError = mapFsError(error, "Failed to restore item from Trash");
      if (mappedError.code !== "not_found") {
        throw mappedError;
      }

      // Treat resolver races as recoverable when the source still exists at the
      // already-validated path from the initial Trash lookup.
      const sourceStillExists = await pathExists(trashPath.absolutePath);
      if (!sourceStillExists) {
        throw mappedError;
      }
    }
    const destinationRelativePath = toPosixRelative(
      trashPath.rootPath,
      destinationAbsolutePath,
    );
    await assertMutationTargetSafe(trashPath.rootPath, destinationRelativePath);

    let restored = destinationAbsolutePath;
    if (collisionMode === "keep-both") {
      restored = await moveToFreeName(sourceAbsolutePath, destinationAbsolutePath);
    } else {
      const put = () => moveEntry(sourceAbsolutePath, destinationAbsolutePath);
      await (replacing ? replaceEntry(destinationAbsolutePath, put) : put());
    }
    await deleteTrashEntryFromDb(trashPath.relativePath);
    const trashRoot = await assertTrashPath(trashFolderPath(trashPath.segments));
    await pruneEmptyAncestors(trashRoot.absolutePath, trashPath.absolutePath);

    return {
      restoredPath: toPosixRelative(trashPath.rootPath, restored),
      sourceTrashPath: trashPath.relativePath,
    };
  } catch (error) {
    throw mapFsError(error, "Failed to restore item from Trash");
  }
}

export async function deleteFromTrash(pathInput: string) {
  let trashPath: ResolvedFilesPath;

  try {
    trashPath = await assertTrashItem(pathInput);
    const sourceInfo = await lstat(trashPath.absolutePath);
    if (sourceInfo.isSymbolicLink()) {
      throw new TrashServiceError("Symlinks are not allowed", {
        code: "symlink_blocked",
        statusCode: 403,
      });
    }

    await assertMutationTargetSafe(trashPath.rootPath, trashPath.relativePath);
    await assertNothingMountedIn(trashPath.absolutePath);
    await rm(trashPath.absolutePath, {
      recursive: true,
      force: false,
    });
    const removedEntry = await deleteTrashEntryFromDb(trashPath.relativePath);
    if (removedEntry) await forgetFavorites([removedEntry.originalPath]);
    const trashRoot = await assertTrashPath(trashFolderPath(trashPath.segments));
    await pruneEmptyAncestors(trashRoot.absolutePath, trashPath.absolutePath);

    return {
      deleted: true,
      path: trashPath.relativePath,
    };
  } catch (error) {
    throw mapFsError(error, "Failed to permanently delete item from Trash");
  }
}

export async function emptyTrash() {
  try {
    const folders = await listTrashFolders();
    let failure: unknown = null;
    for (const folder of folders) {
      for (const name of await readdir(folder.absolutePath)) {
        const item = path.join(folder.absolutePath, name);
        // One that fails (read-only drive, unplugged just now) must not keep the rest.
        try {
          await assertNothingMountedIn(item);
          await rm(item, { recursive: true, force: true });
        } catch (error) {
          failure ??= error;
        }
      }
    }

    // The record of an unplugged drive stays: its files are still there.
    const emptied = new Set(folders.map((folder) => folder.relativePath));
    const deleted: string[] = [];
    for (const { trashPath, originalPath } of await listTrashEntriesFromDb()) {
      if (!emptied.has(trashFolderPath(trashPath.split("/")))) continue;
      // Not deleted, or put there meanwhile.
      if (await resolvePath(trashPath).then(() => true, () => false)) continue;
      await deleteTrashEntryFromDb(trashPath);
      deleted.push(originalPath);
    }
    await forgetFavorites(deleted);
    if (failure) throw failure;

    return { deletedCount: deleted.length };
  } catch (error) {
    throw mapFsError(error, "Failed to empty Trash");
  }
}

/** Past this many entries the size is left out rather than slowing the sidebar. */
const SUMMARY_MAX_ENTRIES = 20_000;

/** What the sidebar shows for the Trash: full or empty, and how much. */
export async function getTrashSummary(): Promise<TrashSummaryResponse> {
  let folders: ResolvedFilesPath[];
  try {
    folders = await listTrashFolders();
  } catch (error) {
    throw mapFsError(error, "Failed to read Trash");
  }

  const top: string[] = [];
  for (const folder of folders) {
    const names = await readdir(folder.absolutePath).catch(() => [] as string[]);
    top.push(...names.map((name) => path.join(folder.absolutePath, name)));
  }
  let totalBytes: number | null = 0;
  let visited = 0;
  const pending = [...top];

  while (pending.length > 0 && totalBytes !== null) {
    const current = pending.pop()!;
    visited += 1;
    if (visited > SUMMARY_MAX_ENTRIES) {
      totalBytes = null;
      break;
    }
    const info = await lstat(current).catch(() => null);
    if (!info || info.isSymbolicLink()) continue;
    if (info.isDirectory()) {
      const children = await readdir(current).catch(() => [] as string[]);
      for (const child of children) pending.push(path.join(current, child));
    } else {
      totalBytes += info.size;
    }
  }

  return { itemCount: top.length, totalBytes };
}
