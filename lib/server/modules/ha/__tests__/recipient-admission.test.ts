import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { RecipientAdmissionStore } from "../recipient-admission";
import type { CheckpointScope } from "../replica-manifest";

it("durably reserves exactly one recipient checkpoint until it commits", async () => {
  const root = await mkdtemp(join(tmpdir(), "ha-recipient-admission-"));
  try {
    const path = join(root, "admission");
    const scope: CheckpointScope = {
      version: 1, clusterId: randomUUID(), sourceNodeId: randomUUID(), targetNodeId: randomUUID(),
      generation: 2, checkpointId: randomUUID(), previousCheckpointDigest: null, planDigest: "a".repeat(64),
    };
    const first = new RecipientAdmissionStore(path);
    expect(await first.load()).toBeNull();
    await first.reserve(scope, null);
    const reopened = new RecipientAdmissionStore(path);
    expect(await reopened.load()).toEqual(scope);
    await reopened.reserve(scope, null);
    const next = { ...scope, checkpointId: randomUUID(), previousCheckpointDigest: "b".repeat(64) };
    await expect(reopened.reserve(next, null)).rejects.toThrow("conflict");
    await expect(reopened.reserve({ ...scope, planDigest: "c".repeat(64) }, scope.checkpointId)).rejects.toThrow("conflict");
    await reopened.reserve(next, scope.checkpointId);
    expect(await first.load()).toEqual(next);
  } finally { await rm(root, { recursive: true, force: true }); }
});
