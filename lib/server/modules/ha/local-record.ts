import "server-only";

import { constants } from "node:fs";
import { lstat, mkdir, open, rename, rm, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { ClusterStateError } from "./state";

const MAX_RECORD_BYTES = 64 * 1024;
type RecordName = "state.json" | "enrollment.json" | "pairing.json" | "identity.json" | "join-intent.json" | "ha-events.json" | "checkpoint.json" | "recipient-key.json" | "recipient-admission.json" | "stage.json" | "config.json";

function isCode(error: unknown, code: string) {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

// The caller supplies a trusted host-local directory, not a user/network path.
// Do not put it in a replicated or restored application directory.
async function assertPrivateDirectory(directory: string) {
  const stat = await lstat(directory).catch((error: unknown) => {
    if (isCode(error, "ENOENT")) throw new ClusterStateError("missing");
    throw error;
  });
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 ||
      (process.getuid && stat.uid !== process.getuid())) {
    throw new ClusterStateError("unsafe-path");
  }
}

async function syncDirectory(directory: string) {
  const handle = await open(directory, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await handle.sync(); } finally { await handle.close(); }
}

async function readRecord<T>(directory: string, name: RecordName, parse: (value: unknown) => T): Promise<T> {
  const file = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch((error: unknown) => {
      if (isCode(error, "ENOENT")) throw new ClusterStateError("missing");
      if (isCode(error, "ELOOP")) throw new ClusterStateError("unsafe-path");
      throw error;
    });
  try {
    const stat = await file.stat();
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 ||
        (process.getuid && stat.uid !== process.getuid())) throw new ClusterStateError("unsafe-path");
    if (stat.size > MAX_RECORD_BYTES) throw new ClusterStateError("invalid");
    const buffer = Buffer.alloc(MAX_RECORD_BYTES + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== stat.size || bytesRead > MAX_RECORD_BYTES) throw new ClusterStateError("invalid");
    try { return parse(JSON.parse(buffer.subarray(0, bytesRead).toString("utf8"))); }
    catch { throw new ClusterStateError("invalid"); }
  } finally { await file.close(); }
}

async function persist<T>(directory: string, name: RecordName, record: T) {
  const contents = JSON.stringify(record);
  if (Buffer.byteLength(contents) > MAX_RECORD_BYTES) throw new ClusterStateError("invalid");
  const temporary = join(directory, `.state-${randomUUID()}.tmp`);
  try {
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(contents, "utf8"); await handle.sync(); }
    finally { await handle.close(); }
    await rename(temporary, join(directory, name));
    await syncDirectory(directory);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** A leftover lock after a crash is intentionally not auto-broken.
 * The recovery workflow must reconcile ownership before unlocking.
 */
async function withLock<T>(directory: string, action: () => Promise<T>): Promise<T> {
  await assertPrivateDirectory(directory);
  const lock = join(directory, ".state-lock");
  try { await mkdir(lock, { mode: 0o700 }); }
  catch (error) {
    if (isCode(error, "EEXIST")) throw new ClusterStateError("busy");
    throw error;
  }
  // A failed durability step is deliberately fail-closed and leaves the lock.
  await syncDirectory(directory);
  let release = false;
  try {
    const result = await action();
    release = true;
    return result;
  } catch (error) {
    // Validation failures are known-safe; unknown I/O failures require recovery.
    release = error instanceof ClusterStateError;
    throw error;
  } finally {
    if (release) { await rmdir(lock); await syncDirectory(directory); }
  }
}

/** Internal durable local-record primitive. No timers, no network, no implicit
 * initialization after a record disappears. Supply a trusted private directory.
 */
export class LocalRecordStore<T> {
  constructor(private readonly directory: string, private readonly name: RecordName, private readonly parse: (value: unknown) => T) {}

  async load(): Promise<T> {
    // Concurrent readers/writers are normal (status poll + peer probe);
    // retry briefly on lock contention instead of failing "busy".
    for (let attempt = 0; ; attempt++) {
      try {
        return await withLock(this.directory, () => readRecord(this.directory, this.name, this.parse));
      } catch (error) {
        if (!(error instanceof ClusterStateError) || error.code !== "busy" || attempt >= 40) throw error;
        await new Promise(r => setTimeout(r, 50));
      }
    }
  }

  /** Lock-free snapshot for display-only reads (e.g. the Logs view).
   * Records are replaced by atomic rename, so a snapshot always sees one
   * complete record — the old or the new one, never a torn write — and
   * readers no longer exclude each other or fail "busy" behind a writer.
   * Never use this where a decision depends on the record being current
   * or on no transition being in flight; those paths keep load(). */
  async loadSnapshot(): Promise<T> {
    await assertPrivateDirectory(this.directory);
    return readRecord(this.directory, this.name, this.parse);
  }

  async initialize(create: () => T | Promise<T>): Promise<T> {
    try { await mkdir(this.directory, { mode: 0o700 }); }
    catch (error) {
      if (isCode(error, "EEXIST")) return this.load();
      throw error;
    }
    await syncDirectory(dirname(this.directory));
    return withLock(this.directory, async () => {
      const record = this.parse(await create());
      await persist(this.directory, this.name, record);
      return record;
    });
  }

  async update(transform: (previous: T) => T): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.updateLocked(transform);
      } catch (error) {
        if (!(error instanceof ClusterStateError) || error.code !== "busy" || attempt >= 40) throw error;
        await new Promise(r => setTimeout(r, 50));
      }
    }
  }

  private async updateLocked(transform: (previous: T) => T): Promise<T> {
    return withLock(this.directory, async () => {
      const previous = await readRecord(this.directory, this.name, this.parse);
      const next = this.parse(transform(previous));
      await persist(this.directory, this.name, next);
      return next;
    });
  }
}
