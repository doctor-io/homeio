import "server-only";

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { chmod, mkdir, open, opendir, utimes, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { manifestPathSegments, type ManifestEntry, type ManifestScope, type ManifestSummary } from "./replica-manifest";
import type { ChunkGate } from "./resource-budget";
import { consumeSourceInventory, recheckInventoryRoot } from "./source-inventory";
import { ClusterStateError } from "./state";
import { openManagedDirectory, type inspectManagedRoot } from "./storage-measure";
import { verifyStagedFile, type ReplicaFileDescriptor } from "./verified-file";

type Root = Awaited<ReturnType<typeof inspectManagedRoot>>;

function conflict(): never { throw new ClusterStateError("conflict"); }

function sameSummary(a: ManifestSummary, b: ManifestSummary) {
  return a.digest === b.digest && a.entries === b.entries && a.files === b.files &&
    a.bytes === b.bytes && a.largestFile === b.largestFile;
}

async function assertEmptyPrivate(root: Root): Promise<FileHandle> {
  await recheckInventoryRoot(root);
  const anchor = await openManagedDirectory(root.path);
  try {
    const stat = await anchor.stat({ bigint: true });
    if ((stat.mode & 0o077n) !== 0n || stat.ino.toString() !== root.inode) conflict();
    const entries = await opendir(`/proc/self/fd/${anchor.fd}`);
    try { if (await entries.read()) conflict(); } finally { await entries.close(); }
    return anchor;
  } catch (error) {
    await anchor.close();
    throw error;
  }
}

function destinationPath(anchor: FileHandle, entry: ManifestEntry): string {
  const segments = manifestPathSegments(entry.path);
  return join(`/proc/self/fd/${anchor.fd}`, ...segments);
}

async function copyVerifiedFile(options: {
  staging: Root;
  descriptor: ReplicaFileDescriptor;
  entry: Extract<ManifestEntry, { kind: "file" }>;
  destination: string;
  gate: ChunkGate;
  signal: AbortSignal;
}) {
  const { staging, descriptor, entry, destination, gate, signal } = options;
  await verifyStagedFile({ directory: staging.path, directoryIdentity: staging, expected: descriptor, gate, signal });
  const stagingAnchor = await openManagedDirectory(staging.path);
  let source: FileHandle | undefined;
  let target: FileHandle | undefined;
  try {
    source = await open(join(`/proc/self/fd/${stagingAnchor.fd}`, `file-${descriptor.id}`),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await source.stat({ bigint: true });
    if (!stat.isFile() || stat.size !== BigInt(entry.bytes) || stat.nlink !== 1n) conflict();
    target = await open(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    const hash = createHash("sha256");
    let offset = 0;
    while (offset < entry.bytes) {
      const length = Math.min(256 * 1024, entry.bytes - offset);
      const chunk = await gate.chunk(length, async (chunkSignal) => {
        chunkSignal.throwIfAborted();
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await source!.read(buffer, 0, length, offset);
        if (bytesRead !== length) conflict();
        return buffer;
      });
      hash.update(chunk);
      let written = 0;
      while (written < chunk.length) {
        const result = await target.write(chunk, written, chunk.length - written, offset + written);
        if (!result.bytesWritten) conflict();
        written += result.bytesWritten;
      }
      offset += length;
    }
    if (hash.digest("hex") !== entry.sha256) conflict();
    await target.chmod(entry.mode);
    const mtime = Number(BigInt(entry.mtimeNs) / 1_000_000n) / 1000;
    await target.utimes(mtime, mtime);
    await target.sync();
  } finally {
    await target?.close();
    await source?.close();
    await stagingAnchor.close();
  }
}

/**
 * Materialize a verified received dataset (private `file-<id>` objects +
 * manifest.ndjson) into an empty private destination tree, restoring paths,
 * modes and mtimes. Every file is re-verified against the manifest digest
 * before and during the copy; the destination is never a live workload root
 * chosen by a peer — the coordinator supplies locally approved roots and
 * activates the tree only through the fenced switchover path. A failure
 * leaves a partial tree that must be discarded explicitly, never activated.
 *
 * Ownership: "require" fails closed when an entry's uid/gid cannot be
 * preserved by this process; "current-user" is an explicit local policy for
 * single-user installs and reports how many entries were remapped.
 */
export async function materializeDataset(options: {
  staging: Root;
  destination: Root;
  scope: ManifestScope;
  expectedSummary: ManifestSummary;
  maxSpoolBytes: number;
  gate: ChunkGate;
  signal: AbortSignal;
  ownership: "require" | "current-user";
}): Promise<{ summary: ManifestSummary; remappedOwnership: number }> {
  const { staging, destination, scope, expectedSummary, maxSpoolBytes, gate, signal } = options;
  if (staging.path === destination.path || staging.inode === destination.inode &&
      staging.filesystemId === destination.filesystemId) conflict();
  const anchor = await assertEmptyPrivate(destination);
  let remappedOwnership = 0;
  const uid = process.getuid?.() ?? 0;
  const gid = process.getgid?.() ?? 0;
  const checkOwnership = (entry: ManifestEntry) => {
    if (entry.uid === uid && entry.gid === gid) return;
    if (options.ownership === "require" && uid !== 0) conflict();
    if (uid !== 0) remappedOwnership++;
  };
  try {
    const summary = await consumeSourceInventory({
      spool: staging, scope, signal, maxSpoolBytes,
      onEntry: async (entry, descriptor) => {
        signal.throwIfAborted();
        checkOwnership(entry);
        if (entry.kind === "directory") {
          if (entry.path !== "") {
            await mkdir(destinationPath(anchor, entry), { mode: 0o700 });
          }
          return;
        }
        if (!descriptor) conflict();
        await copyVerifiedFile({
          staging, descriptor, entry, destination: destinationPath(anchor, entry), gate, signal,
        });
        if (uid === 0 && (entry.uid !== uid || entry.gid !== gid)) {
          const handle = await open(destinationPath(anchor, entry), constants.O_RDONLY | constants.O_NOFOLLOW);
          try { await handle.chown(entry.uid, entry.gid); } finally { await handle.close(); }
        }
      },
    });
    if (!sameSummary(summary, expectedSummary)) conflict();
    // Second pass: directory modes/mtimes only after children exist, so a
    // read-only directory in the manifest cannot block materialization.
    const directories: ManifestEntry[] = [];
    const again = await consumeSourceInventory({
      spool: staging, scope, signal, maxSpoolBytes,
      onEntry: async (entry) => { if (entry.kind === "directory") directories.push(entry); },
    });
    if (!sameSummary(again, expectedSummary)) conflict();
    for (const entry of directories.reverse()) {
      const path = entry.path === "" ? `/proc/self/fd/${anchor.fd}` : destinationPath(anchor, entry);
      if (uid === 0 && (entry.uid !== uid || entry.gid !== gid)) {
        const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
        try { await handle.chown(entry.uid, entry.gid); } finally { await handle.close(); }
      }
      await chmod(path, entry.path === "" ? 0o700 : entry.mode);
      const mtime = Number(BigInt(entry.mtimeNs) / 1_000_000n) / 1000;
      await utimes(path, mtime, mtime);
    }
    await anchor.sync();
    await recheckInventoryRoot(destination);
    await recheckInventoryRoot(staging);
    return { summary, remappedOwnership };
  } finally {
    await anchor.close();
  }
}

/** Publish a materialized tree by atomic no-replace rename within one
 * filesystem. The live path must not exist; replacing a live tree is a
 * separate fenced activation step that first moves the old tree aside for
 * divergence preservation. */
export async function publishMaterializedTree(options: {
  materializedPath: string;
  livePath: string;
}): Promise<void> {
  const { materializedPath, livePath } = options;
  if (!materializedPath.startsWith("/") || !livePath.startsWith("/") ||
      materializedPath === livePath) conflict();
  // link+unlink is not valid for directories; use rename via fs/promises
  // with an existence pre-check. Callers hold the operation lock, so the
  // check/rename window is not reachable by another HA operation.
  const { rename, lstat } = await import("node:fs/promises");
  try {
    await lstat(livePath);
    conflict();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await rename(materializedPath, livePath);
}
