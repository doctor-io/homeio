import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_REPLICATION_INTERVAL_MINUTES, parseHaConfig,
  resolveReplicationIntervalMinutes,
} from "../config";

describe("HA checkpoint interval default", () => {
  it("defaults a first-time configuration to scheduled replication", () => {
    expect(DEFAULT_REPLICATION_INTERVAL_MINUTES).toBe(15);
    expect(resolveReplicationIntervalMinutes({})).toBe(15);
    expect(resolveReplicationIntervalMinutes({ requested: undefined, existing: undefined }))
      .toBe(15);
  });

  it("preserves an explicit manual-only opt-out and explicit intervals", () => {
    expect(resolveReplicationIntervalMinutes({ requested: null })).toBeNull();
    expect(resolveReplicationIntervalMinutes({ requested: null, existing: 15 })).toBeNull();
    expect(resolveReplicationIntervalMinutes({ requested: 60, existing: null })).toBe(60);
  });

  it("preserves the saved interval when setup re-runs without one", () => {
    // Re-running join/setup must not override a chosen cadence or opt-out,
    // including configs saved before the scheduled default existed.
    expect(resolveReplicationIntervalMinutes({ existing: null })).toBeNull();
    expect(resolveReplicationIntervalMinutes({ existing: 30 })).toBe(30);
  });

  it("accepts the default and manual-only in a saved config, rejects too-fast", () => {
    const base = {
      version: 1,
      peerEndpoint: { host: "192.168.1.20", port: 47821 },
      localEndpoint: { host: "192.168.1.10", port: 47821 },
      peerNodeId: randomUUID(),
      datasets: [
        { datasetId: "homeio-db", kind: "database-checkpoint",
          consistency: "logical-dump", maxSpoolBytes: 1024 },
        { datasetId: "files", kind: "files",
          consistency: "quiesced", maxSpoolBytes: 1024 },
      ],
      sourceRoots: { files: "/srv/files" },
      stagingRoots: { "homeio-db": "/srv/stage/db", files: "/srv/stage/files" },
      planDigest: "a".repeat(64),
      layoutDigest: "b".repeat(64),
      maxBundleBytes: 1024,
      automaticFailover: false,
    };
    expect(parseHaConfig({
      ...base,
      replicationIntervalMinutes: DEFAULT_REPLICATION_INTERVAL_MINUTES,
    }).replicationIntervalMinutes).toBe(15);
    expect(parseHaConfig({ ...base, replicationIntervalMinutes: null })
      .replicationIntervalMinutes).toBeNull();
    expect(() => parseHaConfig({ ...base, replicationIntervalMinutes: 4 })).toThrow();
  });
});
