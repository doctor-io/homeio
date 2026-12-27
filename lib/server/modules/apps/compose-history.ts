import "server-only";

import { constants } from "node:fs";
import { lstat, open, readFile, realpath, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { resolveStoreStacksRoot } from "@/lib/server/storage/data-root";
import { logServerAction } from "@/lib/server/logging/logger";

const MAX_BYTES = 1024 * 1024;

/** Only Homeio-managed stack directories may contain a revision. */
async function revisionPath(composePath: string) {
  const root = await realpath(resolveStoreStacksRoot());
  const actual = await realpath(composePath);
  const relative = path.relative(root, actual);
  if (!relative.includes(path.sep) || relative.startsWith("..") || path.isAbsolute(relative) ||
      actual !== path.join(await realpath(path.dirname(composePath)), path.basename(composePath))) {
    throw new Error("Compose is outside the managed stack directory");
  }
  return path.join(path.dirname(actual), "." + path.basename(actual) + ".homeio-previous");
}

/** Keep the last successfully replaced YAML, not the separate .env file. */
export async function rememberPreviousCompose(composePath: string, previous: string) {
  let temporary: string | undefined;
  try {
    if (Buffer.byteLength(previous) > MAX_BYTES) return;
    const revision = await revisionPath(composePath);
    if (await readFile(composePath, "utf8") === previous) return;
    temporary = revision + "." + randomUUID();
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(previous, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, revision);
  } catch {
    // A history failure must not undo a working deployment. Never log YAML.
    logServerAction({ level: "warn", layer: "service", action: "apps.compose.history", message: "Could not retain the previous compose revision" });
  } finally {
    if (temporary) await rm(temporary, { force: true }).catch(() => undefined);
  }
}

export async function readPreviousCompose(composePath: string): Promise<string | null> {
  try {
    const revision = await revisionPath(composePath);
    const info = await lstat(revision);
    if (!info.isFile() || info.size > MAX_BYTES || (info.mode & 0o077) !== 0) return null;
    const handle = await open(revision, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size > MAX_BYTES || (opened.mode & 0o077) !== 0) return null;
      const buffer = Buffer.alloc(MAX_BYTES + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      return offset > MAX_BYTES ? null : buffer.subarray(0, offset).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}
