import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { assessPreflight, type SourcePreflight, type TargetPreflight } from "../preflight";

const GIB = 1024 ** 3;
function fixture(): { source: SourcePreflight; target: TargetPreflight } {
  const capabilities = { homeioVersion: "2.2.0", databaseSchema: "42", platform: "linux" as const, architecture: "x64" as const, dockerApi: "1.45" };
  const source: SourcePreflight = {
    version: 1, clusterId: randomUUID(), primaryNodeId: randomUUID(), manifestDigest: "a".repeat(64),
    capabilities, workload: { ramBytes: 4 * GIB, cpuCores: 2 },
    datasets: [
      { id: "appdata", kind: "files", consistency: "quiesced", bytes: 30 * GIB, stagingBytes: GIB, entries: 800 },
      { id: "db", kind: "database-checkpoint", consistency: "logical-dump", bytes: 10 * GIB, stagingBytes: GIB, entries: 100 },
    ],
    externalDependencies: [],
  };
  const target: TargetPreflight = {
    version: 1, nodeId: randomUUID(), capabilities: { ...capabilities },
    workload: { ramBytes: 8 * GIB, cpuCores: 4 }, hasConflictingWorkloads: false,
    filesystems: [{ id: "dev-1", totalBytes: 100 * GIB, availableBytes: 60 * GIB, availableInodes: 5000,
      reserveBytes: 0, localPersistent: true, unixOwnership: true, caseSensitive: true }],
    mappings: [
      { datasetId: "appdata", filesystemId: "dev-1", path: "appdata", existing: "empty", replicaClusterId: null, replicaManifestDigest: null },
      { datasetId: "db", filesystemId: "dev-1", path: "db", existing: "empty", replicaClusterId: null, replicaManifestDigest: null },
    ],
  };
  return { source, target };
}

describe("initial HA admission preflight", () => {
  it("uses selected data, groups shared filesystems, and reserves headroom", () => {
    const { source, target } = fixture();
    const report = assessPreflight(source, target);
    expect(report.allowed).toBe(true);
    expect(report.filesystems).toEqual([{
      filesystemId: "dev-1", dataBytes: 40 * GIB, stagingBytes: 2 * GIB, reserveBytes: 5 * GIB,
      availableBytes: 60 * GIB, projectedFreeBytes: 18 * GIB, entries: 900,
    }]);
    target.filesystems[0].availableBytes = 46 * GIB;
    const blocked = assessPreflight(source, target);
    expect(blocked.allowed).toBe(false);
    expect(blocked.issues).toContainEqual({ severity: "block", code: "insufficient-space", filesystemId: "dev-1", required: 47 * GIB, available: 46 * GIB });
    expect(blocked.digest).not.toBe(report.digest);
    expect(blocked.planDigest).toBe(report.planDigest);
    target.filesystems[0].availableBytes = 48 * GIB;
    expect(assessPreflight(source, target).issues).toContainEqual({ severity: "warning", code: "near-capacity", filesystemId: "dev-1", available: 6 * GIB });
  });

  it("measures separate mounts independently, refuses duplicate/overlapping mappings and traversal", () => {
    const { source, target } = fixture();
    target.filesystems.push({ ...target.filesystems[0], id: "dev-2", totalBytes: 20 * GIB, availableBytes: 16 * GIB });
    target.mappings[1].filesystemId = "dev-2";
    expect(assessPreflight(source, target).allowed).toBe(true);
    target.filesystems[1].availableBytes = 11 * GIB;
    expect(assessPreflight(source, target).issues.some(issue => issue.code === "insufficient-space" && issue.filesystemId === "dev-2")).toBe(true);
    target.mappings[1] = { ...target.mappings[1], filesystemId: "dev-1", path: "appdata/db" };
    expect(assessPreflight(source, target).issues.some(issue => issue.code === "overlapping-paths")).toBe(true);
    target.filesystems.push({ ...target.filesystems[0] });
    expect(assessPreflight(source, target).issues.some(issue => issue.code === "duplicate-filesystem")).toBe(true);
    target.mappings[1].path = "../outside";
    expect(() => assessPreflight(source, target)).toThrow("HA state: invalid");
  });

  it("blocks incompatible versions/platforms, unsupported data and insufficient resource/inodes", () => {
    const { source, target } = fixture();
    target.capabilities = { ...target.capabilities, homeioVersion: "2.1.0", architecture: "arm64", dockerApi: "1.40" };
    target.workload = { ramBytes: GIB, cpuCores: 1 };
    target.filesystems[0].availableInodes = 1;
    target.filesystems[0].unixOwnership = false;
    source.datasets[0].consistency = "unsupported";
    target.hasConflictingWorkloads = true;
    const result = assessPreflight(source, target);
    expect(result.allowed).toBe(false);
    expect(result.issues.map(issue => issue.code)).toEqual(expect.arrayContaining([
      "incompatible-version", "incompatible-platform", "incompatible-docker", "insufficient-ram", "insufficient-cpu",
      "insufficient-inodes", "unsupported-filesystem", "unsupported-consistency", "existing-workloads",
    ]));
  });

  it("blocks unrelated target data and accepts only a locally verified matching replica", () => {
    const { source, target } = fixture();
    target.mappings[0].existing = "unknown";
    expect(assessPreflight(source, target).allowed).toBe(false);
    target.mappings[0] = { ...target.mappings[0], existing: "verified-replica", replicaClusterId: randomUUID(), replicaManifestDigest: source.manifestDigest };
    expect(assessPreflight(source, target).allowed).toBe(false);
    target.mappings[0].replicaClusterId = source.clusterId;
    expect(assessPreflight(source, target).allowed).toBe(true);
    target.mappings.pop();
    expect(assessPreflight(source, target).issues.some(issue => issue.code === "missing-mapping")).toBe(true);
  });

  it("blocks unreplicated external dependencies with field-level reasons, warns only for stateless ones", () => {
    const { source, target } = fixture();
    source.externalDependencies = [
      { appId: "jellyfin", service: "jellyfin", field: "volumes[0].source", kind: "bind-mount",
        severity: "block", reason: "jellyfin mounts /mnt/media outside the replicated folders." },
      { appId: "jellyfin", service: "jellyfin", field: "volumes[1].source", kind: "bind-mount",
        severity: "warning", reason: "jellyfin reads /etc/localtime, which is not replicated." },
    ];
    const report = assessPreflight(source, target);
    expect(report.allowed).toBe(false);
    expect(report.issues).toContainEqual(expect.objectContaining({
      severity: "block", code: "external-dependency", appId: "jellyfin",
      field: "jellyfin.jellyfin.volumes[0].source",
      message: expect.stringContaining("/mnt/media"),
    }));
    expect(report.issues).toContainEqual(expect.objectContaining({
      severity: "warning", code: "external-dependency",
      field: "jellyfin.jellyfin.volumes[1].source",
    }));
    source.externalDependencies = [source.externalDependencies[1]];
    expect(assessPreflight(source, target).allowed).toBe(true);
  });

  it("blocks admission when external dependencies were never checked", () => {
    const { source, target } = fixture();
    delete source.externalDependencies;
    const report = assessPreflight(source, target);
    expect(report.allowed).toBe(false);
    expect(report.issues).toContainEqual(expect.objectContaining({
      severity: "block", code: "external-dependencies-unchecked",
    }));
  });

  it("fails safely on summed byte overflow instead of wrapping into acceptance", () => {
    const { source, target } = fixture();
    for (const item of source.datasets) item.bytes = Number.MAX_SAFE_INTEGER;
    expect(assessPreflight(source, target).issues).toContainEqual({ severity: "block", code: "measurement-overflow", filesystemId: "dev-1" });
  });
});
