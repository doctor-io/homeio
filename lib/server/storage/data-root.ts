import "server-only";

import { serverEnv } from "@/lib/server/env";
import { mkdir } from "node:fs/promises";
import path from "node:path";

export const DATA_SUBDIRECTORIES = [
  "AppData",
  "Documents",
  "Media",
  "Download",
  ".Shared",
  ".Network",
  ".Trash",
] as const;

let resolvedDataRoot: string | null = null;

function resolveConfiguredPath(inputPath: string) {
  return path.isAbsolute(inputPath)
    ? inputPath
    : path.resolve(/* turbopackIgnore: true */ process.cwd(), inputPath);
}

/**
 * The Docker install keeps stacks in their own volume at /stacks, whose parent
 * is "/": the data root is then the folder holding STORE_APP_DATA_ROOT (the
 * mounted /DATA), not the filesystem root.
 */
function stacksSitAtFilesystemRoot() {
  return path.dirname(resolveConfiguredPath(serverEnv.STORE_STACKS_ROOT)) === "/";
}

function resolvePrimaryDataRoot() {
  const stacksParent = path.dirname(resolveConfiguredPath(serverEnv.STORE_STACKS_ROOT));
  if (stacksParent !== "/") return stacksParent;
  const appDataParent = path.dirname(resolveConfiguredPath(serverEnv.STORE_APP_DATA_ROOT));
  return appDataParent === "/" ? stacksParent : appDataParent;
}

/**
 * Where a Docker install up to 1.11 put app data: with stacks at /stacks it
 * fell back to DATA under the working directory (/app/DATA). An app installed
 * then, which recorded no folder of its own, keeps its data there.
 */
export function legacyDockerAppDataRoot() {
  return stacksSitAtFilesystemRoot() ? path.resolve(process.cwd(), "DATA", "AppData") : null;
}

export function resolveStoreStacksRoot() {
  const configured = resolveConfiguredPath(serverEnv.STORE_STACKS_ROOT);
  if (!resolvedDataRoot) {
    return configured;
  }

  const primaryDataRoot = resolvePrimaryDataRoot();
  if (resolvedDataRoot === primaryDataRoot) {
    return configured;
  }

  return path.join(resolvedDataRoot, "Apps");
}

/** The 720p copies of Photos' videos. Made again from the originals, so backups leave them out. */
export function resolveLightVideosDir() {
  return path.join(resolveStoreStacksRoot(), ".photos", "videos");
}

export function resolveStoreAppDataRoot() {
  const configured = resolveConfiguredPath(serverEnv.STORE_APP_DATA_ROOT);
  if (!resolvedDataRoot) {
    return configured;
  }

  const primaryDataRoot = resolvePrimaryDataRoot();
  if (resolvedDataRoot === primaryDataRoot) {
    return configured;
  }

  return path.join(resolvedDataRoot, "AppData");
}

/**
 * Where a new app keeps its data: AppData in the folder chosen at first run,
 * or the default when none was chosen or it is the system disk itself.
 */
export function resolveAppDataRootFor(storageRoot: string | null) {
  if (!storageRoot || !path.isAbsolute(storageRoot) || path.resolve(storageRoot) === "/") {
    return resolveStoreAppDataRoot();
  }
  return path.join(path.resolve(storageRoot), "AppData");
}

export function resolveDataRootDirectory() {
  if (resolvedDataRoot) {
    return resolvedDataRoot;
  }
  return path.dirname(resolveStoreStacksRoot());
}

export async function ensureDataRootDirectories() {
  const primaryDataRoot = resolvePrimaryDataRoot();
  const fallbackDataRoot = path.resolve(process.cwd(), "DATA");

  if (primaryDataRoot === "/") {
    console.warn(
      `[Storage] STORE_STACKS_ROOT is set to "${serverEnv.STORE_STACKS_ROOT}" — its parent directory ` +
        `resolves to "/", which is the filesystem root and is not a valid data root. ` +
        `STORE_STACKS_ROOT must be nested at least one level inside a writable volume mount ` +
        `(e.g. /DATA/stacks instead of /stacks). Falling back to ${fallbackDataRoot}.`,
    );
  }

  let dataRoot = primaryDataRoot;

  try {
    // Running as root, mkdir would happily fill "/" itself.
    if (primaryDataRoot === "/") throw new Error("the filesystem root is not a data root");
    await Promise.all(
      DATA_SUBDIRECTORIES.map((name) =>
        mkdir(path.join(/* turbopackIgnore: true */ primaryDataRoot, name), { recursive: true }),
      ),
    );
    resolvedDataRoot = primaryDataRoot;
  } catch (error: unknown) {
    const errorMessage =
      error instanceof Error ? error.message : "unknown error";
    console.warn(
      `[Storage] Cannot create directories at ${primaryDataRoot} (${errorMessage}). Falling back to ${fallbackDataRoot}`,
    );

    await Promise.all(
      DATA_SUBDIRECTORIES.map((name) =>
        mkdir(path.join(fallbackDataRoot, name), { recursive: true }),
      ),
    );

    dataRoot = fallbackDataRoot;
    resolvedDataRoot = fallbackDataRoot;
  }

  return {
    dataRoot,
    subdirectories: [...DATA_SUBDIRECTORIES],
  };
}
