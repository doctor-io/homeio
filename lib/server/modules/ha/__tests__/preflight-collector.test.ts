import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { parseHaConfig } from "../config";
import { collectTargetPreflight } from "../preflight-collector";

describe("HA live preflight mapping", () => {
  it("keeps filesystem-relative paths and the most conservative capability/capacity from every mapping", async () => {
    const config = parseHaConfig({
      version: 1, peerEndpoint: { host: "127.0.0.1", port: 47821 }, peerNodeId: randomUUID(),
      datasets: [
        { datasetId: "db", kind: "database-checkpoint", consistency: "logical-dump", maxSpoolBytes: 4096 },
        { datasetId: "files", kind: "files", consistency: "quiesced", maxSpoolBytes: 4096 },
      ],
      sourceRoots: { files: "/srv/live" }, stagingRoots: { db: "/srv/a/data", files: "/srv/b/data" },
      planDigest: "a".repeat(64), layoutDigest: "b".repeat(64), maxBundleBytes: 4096,
      replicationIntervalMinutes: null, automaticFailover: false,
    });
    const measurement = {
      filesystemId: "dev-1", mountId: 1, filesystemPath: "a/data", existing: "empty" as const,
      totalBytes: 10 * 1024 ** 3, availableBytes: 8 * 1024 ** 3, availableInodes: 120,
      localPersistent: true, unixOwnership: true, caseSensitive: true,
    };
    const measure = vi.fn().mockResolvedValueOnce(measurement).mockResolvedValueOnce({
      ...measurement, filesystemPath: "b/data", availableBytes: 6 * 1024 ** 3,
      availableInodes: 80, unixOwnership: false,
    });
    const target = await collectTargetPreflight({
      nodeId: randomUUID(), config,
      capabilities: { homeioVersion: "2.2.0", databaseSchema: "a".repeat(64), platform: "linux", architecture: "x64", dockerApi: "1.45" },
      hasConflictingWorkloads: false, measure,
    });
    expect(target.mappings.map(x => x.path)).toEqual(["a/data", "b/data"]);
    expect(target.filesystems).toMatchObject([{ availableBytes: 6 * 1024 ** 3, availableInodes: 80, unixOwnership: false }]);
    expect(measure).toHaveBeenCalledTimes(2);
  });
});
