import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";
import { checkpointScopeSchema, manifestScopeSchema, type CheckpointScope } from "./replica-manifest";
import { ClusterStateError } from "./state";

const datasetId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const summarySchema = z.strictObject({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  entries: count.min(1).max(10_000_000),
  files: count,
  bytes: count,
  largestFile: count,
}).refine(summary =>
  summary.files < summary.entries && summary.largestFile <= summary.bytes &&
  BigInt(summary.bytes) <= BigInt(summary.largestFile) * BigInt(summary.files));
const datasetSchema = z.strictObject({
  datasetId,
  kind: z.enum(["files", "stack", "database-checkpoint"]),
  consistency: z.enum(["quiesced", "logical-dump"]),
}).refine(dataset => dataset.consistency === (dataset.kind === "database-checkpoint" ? "logical-dump" : "quiesced"));
const inputSchema = z.strictObject({
  scope: checkpointScopeSchema,
  // Must be the locally approved inventory, not a list chosen by the peer.
  homeioDatabaseDatasetId: datasetId,
  expectedDatasets: z.array(datasetSchema).min(1).max(512),
  manifests: z.array(z.strictObject({
    scope: manifestScopeSchema,
    summary: summarySchema,
  })).min(1).max(512),
});

export const checkpointSetSchema = z.strictObject({
  scope: checkpointScopeSchema,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  datasets: count.min(1).max(512),
  entries: count.min(2).max(5_120_000_000),
  files: count.positive(),
  bytes: count.positive(),
  largestFile: count.positive(),
}).refine(set => set.entries >= set.datasets && set.files <= set.entries - set.datasets &&
  set.largestFile <= set.bytes && BigInt(set.bytes) <= BigInt(set.largestFile) * BigInt(set.files));
export type CheckpointSet = z.infer<typeof checkpointSetSchema>;

function encodeScope(scope: CheckpointScope) {
  return [scope.version, scope.clusterId, scope.generation, scope.sourceNodeId, scope.targetNodeId,
    scope.checkpointId, scope.previousCheckpointDigest, scope.planDigest];
}

/** Bind exactly the approved dataset set, not merely the manifests that arrived.
 * The source must use a real consistency barrier, and the receiver independently
 * reconstruct each manifest from verified bytes and metadata. A logical-dump
 * manifest alone is NOT proof that a database can be restored. This helper has
 * no I/O and grants no replication, restore, ownership or activation rights. */
export function assembleCheckpointSet(input: unknown): CheckpointSet {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new ClusterStateError("invalid");
  const { scope, homeioDatabaseDatasetId, expectedDatasets, manifests } = parsed.data;
  const expected = new Map(expectedDatasets.map(dataset => [dataset.datasetId, dataset]));
  const scopeBytes = JSON.stringify(encodeScope(scope));
  if (expected.size !== expectedDatasets.length || manifests.length !== expected.size ||
      expected.get(homeioDatabaseDatasetId)?.kind !== "database-checkpoint" ||
      expectedDatasets.filter(dataset => dataset.kind === "database-checkpoint").length !== 1) {
    throw new ClusterStateError("conflict", "checkpoint-set-conflict");
  }
  const seen = new Set<string>();
  const records: Array<{ id: string; encoding: string }> = [];
  let entries = 0, files = 0, bytes = 0, largestFile = 0;
  for (const manifest of manifests) {
    const id = manifest.scope.datasetId;
    const dataset = expected.get(id);
    const summary = manifest.summary;
    if (!dataset || seen.has(id) || JSON.stringify(encodeScope(manifest.scope)) !== scopeBytes ||
        (dataset.kind === "database-checkpoint" && (!summary.files || !summary.bytes))) {
      throw new ClusterStateError("conflict", "checkpoint-set-conflict");
    }
    seen.add(id);
    entries += summary.entries;
    files += summary.files;
    bytes += summary.bytes;
    largestFile = Math.max(largestFile, summary.largestFile);
    if (![entries, files, bytes].every(Number.isSafeInteger)) throw new ClusterStateError("invalid");
    records.push({ id, encoding: JSON.stringify([
      id, dataset.kind, dataset.consistency, summary.digest, summary.entries,
      summary.files, summary.bytes, summary.largestFile,
    ]) });
  }
  records.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const hash = createHash("sha256").update(JSON.stringify(["homeio-ha-checkpoint-set-v1", encodeScope(scope), homeioDatabaseDatasetId]) + "\n");
  for (const record of records) hash.update(record.encoding + "\n");
  hash.update(JSON.stringify(["end", records.length, entries, files, bytes, largestFile]) + "\n");
  return { scope, digest: hash.digest("hex"), datasets: records.length, entries, files, bytes, largestFile };
}
