import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyCheckpointOffers } from "../checkpoint-offers";
import type { HaDatasetPlan } from "../coordinator";
import { assembleCheckpointSet } from "../checkpoint-set";
import { ReplicaManifest, type CheckpointScope } from "../replica-manifest";

const scope: CheckpointScope = {
  version: 1, clusterId: randomUUID(), generation: 3, sourceNodeId: randomUUID(),
  targetNodeId: randomUUID(), checkpointId: randomUUID(), previousCheckpointDigest: null, planDigest: "a".repeat(64),
};
const expectedDatasets = [
  { datasetId: "files", kind: "files", consistency: "quiesced" },
  { datasetId: "homeio-db", kind: "database-checkpoint", consistency: "logical-dump" },
  { datasetId: "app", kind: "stack", consistency: "quiesced" },
];
const meta = { mode: 0o700, uid: 1000, gid: 1000, mtimeNs: "0" };
function manifest(datasetId: string, bytes = 12, checkpointScope = scope) {
  const scoped = { ...checkpointScope, datasetId };
  const builder = new ReplicaManifest(scoped);
  builder.append({ ...meta, kind: "directory", path: "" });
  builder.append({ ...meta, kind: "file", path: "data", bytes, sha256: "b".repeat(64) });
  return { scope: scoped, summary: builder.finish() };
}
const manifests = expectedDatasets.map(dataset => manifest(dataset.datasetId));
const input = { scope, homeioDatabaseDatasetId: "homeio-db", expectedDatasets, manifests };

describe("HA complete checkpoint manifest set", () => {
  it("binds every approved dataset deterministically, independent of arrival order", () => {
    const complete = assembleCheckpointSet(input);
    expect(complete).toMatchObject({ datasets: 3, entries: 6, files: 3, bytes: 36, largestFile: 12 });
    expect(assembleCheckpointSet({ ...input, expectedDatasets: [...expectedDatasets].reverse(), manifests: [...manifests].reverse() })).toEqual(complete);
    expect(assembleCheckpointSet({ ...input, manifests: [manifest("files", 13), ...manifests.slice(1)] }).digest).not.toBe(complete.digest);
  });

  it("checks received offers against the signed set before transfer and after verification", () => {
    const set = assembleCheckpointSet(input);
    const plans = expectedDatasets.map(dataset => ({ ...dataset, maxSpoolBytes: 4096 })) as HaDatasetPlan[];
    const offers = manifests.map(item => ({ ...item, maxSpoolBytes: 4096 }));
    expect(() => verifyCheckpointOffers(set, plans, [...offers].reverse())).not.toThrow();
    for (const candidate of [
      offers.slice(1),
      [offers[1], ...offers.slice(1)],
      [{ ...manifest("files", 13), maxSpoolBytes: 4096 }, ...offers.slice(1)],
      [{ ...offers[0], maxSpoolBytes: 4097 }, ...offers.slice(1)],
      [{ ...manifest("files", 12, { ...scope, generation: 4 }), maxSpoolBytes: 4096 }, ...offers.slice(1)],
    ]) expect(() => verifyCheckpointOffers(set, plans, candidate)).toThrow();
    expect(() => verifyCheckpointOffers({ ...set, bytes: set.bytes + 1 }, plans, offers)).toThrow();
  });

  it("never accepts a partial, unknown, duplicate or database-free checkpoint", () => {
    for (const candidate of [
      { ...input, manifests: manifests.slice(1) },
      { ...input, manifests: [manifest("other"), ...manifests.slice(1)] },
      { ...input, manifests: [manifests[1], ...manifests.slice(1)] },
      { ...input, expectedDatasets: [expectedDatasets[0], expectedDatasets[0], expectedDatasets[2]] },
      { ...input, expectedDatasets: [expectedDatasets[0]], manifests: [manifests[0]] },
      { ...input, homeioDatabaseDatasetId: "other-db" },
      { ...input, homeioDatabaseDatasetId: "files" },
      { ...input, manifests: [manifests[0], manifest("homeio-db", 0), manifests[2]] },
    ]) expect(() => assembleCheckpointSet(candidate)).toThrow();
  });

  it("does not mix generations, plans, checkpoint IDs, target nodes or histories", () => {
    for (const changed of [
      { ...scope, generation: 4 }, { ...scope, planDigest: "c".repeat(64) },
      { ...scope, checkpointId: randomUUID() }, { ...scope, targetNodeId: randomUUID() },
      { ...scope, previousCheckpointDigest: "d".repeat(64) },
    ]) expect(() => assembleCheckpointSet({ ...input, manifests: [manifest("files", 12, changed), ...manifests.slice(1)] })).toThrow();
  });

  it("rejects impossible summaries, unsupported consistency and total byte overflow", () => {
    expect(() => assembleCheckpointSet({ ...input, manifests: [
      { ...manifests[0], summary: { ...manifests[0].summary, bytes: 50 } }, ...manifests.slice(1),
    ] })).toThrow();
    expect(() => assembleCheckpointSet({ ...input, expectedDatasets: [
      { ...expectedDatasets[0], consistency: "logical-dump" }, ...expectedDatasets.slice(1),
    ] })).toThrow();
    expect(() => assembleCheckpointSet({ ...input, manifests: [manifest("files", Number.MAX_SAFE_INTEGER), ...manifests.slice(1)] })).toThrow();
  });
});
