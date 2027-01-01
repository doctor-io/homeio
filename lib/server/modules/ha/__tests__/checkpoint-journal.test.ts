import { randomUUID } from "node:crypto";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ReplicaCheckpointJournal } from "../checkpoint-journal";
import type { CheckpointSet } from "../checkpoint-set";

let root: string;
let directory: string;
let journal: ReplicaCheckpointJournal;
let binding: { clusterId: string; targetNodeId: string };
let primary: string;
const evidence = { databaseValidationDigest: "d".repeat(64), stagingSealDigest: "e".repeat(64) };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "homeio-ha-checkpoint-"));
  directory = join(root, "checkpoint");
  binding = { clusterId: randomUUID(), targetNodeId: randomUUID() };
  primary = randomUUID();
  journal = new ReplicaCheckpointJournal(directory, binding);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function intent(previous: CheckpointSet | null = null, generation = 3, sourceNodeId = primary, hash = "a") {
  return {
    set: {
      scope: {
        version: 1 as const, ...binding, generation, sourceNodeId, checkpointId: randomUUID(),
        previousCheckpointDigest: previous?.digest ?? null, planDigest: "b".repeat(64),
      },
      digest: hash.repeat(64), datasets: 2, entries: 4, files: 2, bytes: 100, largestFile: 60,
    },
    sourceReceiptDigest: "c".repeat(64), layoutDigest: "f".repeat(64),
  };
}
async function complete(first = intent(), revision = 0) {
  await journal.begin(revision, first);
  const verified = await journal.recordVerified(revision + 1, { ...first, ...evidence });
  if (verified.pending?.stage !== "verified") throw new Error("missing verification");
  return journal.commit(revision + 2, first.set.digest, verified.pending.proof.digest);
}

describe("durable receiver checkpoint journal", () => {
  it("preserves committed data during a new transfer and resumes after restart", async () => {
    await journal.initialize();
    const first = intent();
    const committed = await complete(first);
    expect(committed.committed?.set).toEqual(first.set);
    const second = intent(first.set, 3, primary, "1");
    await journal.begin(3, second);
    journal = new ReplicaCheckpointJournal(directory, binding);
    const restarted = await journal.load();
    expect(restarted.committed?.set).toEqual(first.set);
    expect(restarted.pending?.stage).toBe("receiving");
    const verified = await journal.recordVerified(4, { ...second, ...evidence });
    expect(verified.committed?.set).toEqual(first.set);
    if (verified.pending?.stage !== "verified") throw new Error("missing verification");
    journal = new ReplicaCheckpointJournal(directory, binding);
    const done = await journal.commit(5, second.set.digest, verified.pending.proof.digest);
    expect(done).toMatchObject({ revision: 6, committed: { set: second.set }, previous: { set: first.set }, pending: null });
  });

  it("rejects partial commits, wrong verification evidence, changed layout/receipt and stale revisions", async () => {
    await journal.initialize();
    const first = intent();
    await journal.begin(0, first);
    await expect(journal.commit(1, first.set.digest, "0".repeat(64))).rejects.toMatchObject({ code: "conflict" });
    await expect(journal.recordVerified(0, { ...first, ...evidence })).rejects.toMatchObject({ code: "conflict" });
    await expect(journal.recordVerified(1, { ...first, ...evidence, layoutDigest: "1".repeat(64) })).rejects.toMatchObject({ code: "conflict" });
    await expect(journal.recordVerified(1, { ...first, ...evidence, sourceReceiptDigest: "1".repeat(64) })).rejects.toMatchObject({ code: "conflict" });
    const verified = await journal.recordVerified(1, { ...first, ...evidence });
    await expect(journal.commit(2, first.set.digest, "0".repeat(64))).rejects.toMatchObject({ code: "conflict" });
    expect((await journal.load()).pending).toEqual(verified.pending);
  });

  it("rejects wrong scope, old generations, wrong history and replays", async () => {
    await journal.initialize();
    const first = intent();
    await expect(journal.begin(0, { ...first, set: { ...first.set, scope: { ...first.set.scope, targetNodeId: randomUUID() } } })).rejects.toMatchObject({ code: "conflict" });
    await complete(first);
    for (const candidate of [
      intent(null, 3, primary, "1"), intent(first.set, 2, primary, "1"),
      intent(first.set, 3, randomUUID(), "1"), first,
    ]) await expect(journal.begin(3, candidate)).rejects.toMatchObject({ code: "conflict" });
    const next = intent(first.set, 4, randomUUID(), "1");
    expect((await journal.begin(3, next)).pending?.set).toEqual(next.set);
  });

  it("detects modification of a verified checkpoint summary even with the original digest", async () => {
    await journal.initialize();
    await complete();
    const file = join(directory, "checkpoint.json");
    const ledger = JSON.parse(await readFile(file, "utf8"));
    ledger.committed.set.bytes = 99;
    await writeFile(file, JSON.stringify(ledger));
    await expect(journal.load()).rejects.toMatchObject({ code: "invalid" });
  });

  it("does not recreate missing/corrupt records, accepts only one concurrent begin", async () => {
    await journal.initialize();
    const attempts = await Promise.allSettled([journal.begin(0, intent()), journal.begin(0, intent())]);
    expect(attempts.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const file = join(directory, "checkpoint.json");
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), revision: -1 }));
    await expect(journal.load()).rejects.toMatchObject({ code: "invalid" });
    await rm(file);
    await expect(journal.initialize()).rejects.toMatchObject({ code: "missing" });
  });
});
