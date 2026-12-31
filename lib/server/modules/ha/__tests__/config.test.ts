import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_REPLICATION_INTERVAL_MINUTES, HaConfigStore, parseHaConfig,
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

describe("HA config persistence", () => {
  it("save -> restart (new store) -> hydrate returns the LATEST config, not the first", async () => {
    const root = await mkdtemp(join(tmpdir(), "homeio-ha-config-"));
    try {
      const dir = join(root, "config");
      const base = {
        version: 1,
        peerNodeId: randomUUID(),
        datasets: [
          { datasetId: "homeio-db", kind: "database-checkpoint",
            consistency: "logical-dump", maxSpoolBytes: 1024 },
          { datasetId: "files", kind: "files",
            consistency: "quiesced", maxSpoolBytes: 1024 },
        ],
        sourceRoots: { files: "/DATA" },
        stagingRoots: { "homeio-db": "/ha/staging/db", files: "/ha/staging/files" },
        planDigest: "0".repeat(64),
        layoutDigest: "b".repeat(64),
        maxBundleBytes: 1024,
        replicationIntervalMinutes: 15,
        automaticFailover: false,
      };
      const oldSubnet = { ...base,
        peerEndpoint: { host: "172.18.0.4", port: 47821 },
        localEndpoint: { host: "172.18.0.5", port: 47821 } };
      const newSubnet = { ...base,
        peerEndpoint: { host: "172.28.0.6", port: 47821 },
        localEndpoint: { host: "172.28.0.5", port: 47821 } };
      const store = new HaConfigStore(dir);
      await store.save(oldSubnet);
      const saved = await store.save(newSubnet);
      expect(saved.peerEndpoint.host).toBe("172.28.0.6");
      // Simulated container restart: fresh store over the same volume.
      const hydrated = await new HaConfigStore(dir).load();
      expect(hydrated?.peerEndpoint).toEqual({ host: "172.28.0.6", port: 47821 });
      expect(hydrated?.localEndpoint).toEqual({ host: "172.28.0.5", port: 47821 });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
