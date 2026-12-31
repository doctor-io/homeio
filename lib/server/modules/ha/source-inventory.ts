import "server-only";

import { constants, type BigIntStats } from "node:fs";
import { lstat, open, readFile, type FileHandle } from "node:fs/promises";
import { runHaInventory, type InventoryLimits } from "@/lib/server/platform/ha-inventory";
import { inspectManagedRoot, openManagedDirectory } from "./storage-measure";
import { ReplicaManifest, parseManifestEntry, type ManifestEntry, type ManifestScope } from "./replica-manifest";
import type { ReplicaFileDescriptor } from "./verified-file";
import { ClusterStateError } from "./state";

const MAX_LINE = 16 * 1024;
const MAX_SPOOL = 256 * 1024 * 1024;
type Root = Awaited<ReturnType<typeof inspectManagedRoot>>;

function overlaps(a: string, b: string) {
  return a === b || a === "/" || b === "/" || a.startsWith(b + "/") || b.startsWith(a + "/");
}
export async function recheckInventoryRoot(root: Root) {
  if (JSON.stringify(await inspectManagedRoot(root.path)) !== JSON.stringify(root)) throw new ClusterStateError("conflict", "source-inventory-conflict");
}

/** Source snapshot/quiescence and protected-root binding are prerequisites
 * owned by the native coordinator. These trusted local roots may not originate
 * from a peer. Initial collector rejects unsupported Linux metadata.
 * Spool and all data are private; no production restore or activation here. */
export async function collectSourceInventory(source: Root, spool: Root, limits: InventoryLimits, signal: AbortSignal) {
  if (!source.localPersistent || !spool.localPersistent || source.filesystemPath === "/" ||
      overlaps(source.path, spool.path) || (source.filesystemId === spool.filesystemId &&
      (source.inode === spool.inode || overlaps(source.filesystemPath, spool.filesystemPath)))) {
    throw new ClusterStateError("unsafe-path");
  }
  await recheckInventoryRoot(source);
  await recheckInventoryRoot(spool);
  await runHaInventory(source, spool, limits, signal);
  await recheckInventoryRoot(source);
  await recheckInventoryRoot(spool);
}

/** Bounded, fatal-UTF8 NDJSON ingestion. Recompute the typed manifest rather
 * than trusting helper totals. The callback is local and must not make any
 * workload writes; no checkpoint is valid until the entire manifest finishes.
 */
export async function consumeSourceInventory(options: {
  spool: Root; scope: ManifestScope; signal: AbortSignal; maxSpoolBytes: number;
  onEntry?: (entry: ManifestEntry, file: ReplicaFileDescriptor | null) => Promise<void>;
}) {
  const { spool, scope, signal, maxSpoolBytes, onEntry } = options;
  if (!Number.isSafeInteger(maxSpoolBytes) || maxSpoolBytes < 1 || maxSpoolBytes > MAX_SPOOL) throw new ClusterStateError("invalid");
  signal.throwIfAborted();
  await recheckInventoryRoot(spool);
  const root = await openManagedDirectory(spool.path);
  try {
    const rootStat = await root.stat({ bigint: true });
    const mount = /^mnt_id:\s*(\d+)/m.exec(await readFile(`/proc/self/fdinfo/${root.fd}`, "utf8"))?.[1];
    if (mount !== spool.mountId || rootStat.ino.toString() !== spool.inode || (rootStat.mode & 0o077n) !== 0n ||
        (process.getuid && rootStat.uid !== BigInt(process.getuid()))) throw new ClusterStateError("unsafe-path");
    const location = `/proc/self/fd/${root.fd}/manifest.ndjson`;
    const file = await open(location, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await file.stat({ bigint: true });
      if (!before.isFile() || before.nlink !== 1n || (before.mode & 0o777n) !== 0o600n ||
          (process.getuid && before.uid !== BigInt(process.getuid())) ||
          before.size < 1n || before.size > BigInt(maxSpoolBytes)) throw new ClusterStateError("unsafe-path");
      const summary = await readManifest(file, Number(before.size), scope, signal, onEntry);
      const [after, atPath] = await Promise.all([file.stat({ bigint: true }), lstat(location, { bigint: true })]);
      if (!unchanged(before, after) || !unchanged(before, atPath)) throw new ClusterStateError("conflict", "source-inventory-conflict");
      await recheckInventoryRoot(spool);
      signal.throwIfAborted();
      return summary;
    } finally { await file.close(); }
  } finally { await root.close(); }
}

function unchanged(before: BigIntStats, current: BigIntStats) {
  return current.isFile() && current.nlink === 1n &&
    current.dev === before.dev && current.ino === before.ino && current.size === before.size &&
    current.mode === before.mode && current.uid === before.uid && current.gid === before.gid &&
    current.mtimeNs === before.mtimeNs && current.ctimeNs === before.ctimeNs;
}

async function readManifest(file: FileHandle, size: number, scope: ManifestScope, signal: AbortSignal,
  onEntry?: (entry: ManifestEntry, descriptor: ReplicaFileDescriptor | null) => Promise<void>) {
  const builder = new ReplicaManifest(scope);
  const buffer = Buffer.alloc(64 * 1024);
  let tail = Buffer.alloc(0);
  let offset = 0;
  const consumeLine = async (line: Buffer) => {
    if (!line.length || line.length > MAX_LINE) throw new ClusterStateError("invalid");
    let entry: unknown;
    try { entry = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line)); }
    catch { throw new ClusterStateError("invalid"); }
    const parsed = parseManifestEntry(entry);
    const descriptor = builder.append(parsed);
    await onEntry?.(parsed, descriptor);
  };
  while (offset < size) {
    signal.throwIfAborted();
    const length = Math.min(buffer.length, size - offset);
    const { bytesRead } = await file.read(buffer, 0, length, offset);
    if (!bytesRead) throw new ClusterStateError("conflict", "source-inventory-conflict");
    offset += bytesRead;
    const batch = Buffer.concat([tail, buffer.subarray(0, bytesRead)]);
    let start = 0;
    for (let end = batch.indexOf(10, start); end >= 0; end = batch.indexOf(10, start)) {
      signal.throwIfAborted();
      await consumeLine(batch.subarray(start, end));
      start = end + 1;
    }
    tail = Buffer.from(batch.subarray(start));
    if (tail.length > MAX_LINE) throw new ClusterStateError("invalid");
  }
  if (tail.length) throw new ClusterStateError("invalid");
  return builder.finish();
}
