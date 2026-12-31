import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { parseHaConfig } from "../config";
import { collectTargetPreflight, scanExternalDependencies } from "../preflight-collector";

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

describe("external dependency scan", () => {
  const roots = ["/DATA"];
  const scan = (compose: string, env: Record<string, string> = {}) =>
    scanExternalDependencies({
      replicatedRoots: roots,
      apps: [{ appId: "jellyfin", composePath: "/DATA/AppData/jellyfin/docker-compose.yml",
        composeContent: compose, env }],
    });

  it("accepts binds and service databases inside the replicated roots", () => {
    expect(scan(`
services:
  jellyfin:
    image: jellyfin/jellyfin
    environment:
      DATABASE_URL: postgres://app:secret@db:5432/app
      REDIS_HOST: cache
    volumes:
      - /DATA/AppData/jellyfin/config:/config
      - ./cache:/cache
  db:
    image: postgres
    volumes:
      - /DATA/AppData/jellyfin/db:/var/lib/postgresql/data
  cache:
    image: redis
`)).toEqual([]);
  });

  it("blocks writable and data bind mounts outside replicated roots, warns for stateless system files", () => {
    const deps = scan(`
services:
  jellyfin:
    image: jellyfin/jellyfin
    volumes:
      - /mnt/media:/media
      - /srv/photos:/photos:ro
      - /etc/localtime:/etc/localtime:ro
      - type: bind
        source: /opt/keys
        target: /keys
        read_only: true
`);
    expect(deps).toEqual(expect.arrayContaining([
      expect.objectContaining({ severity: "block", kind: "bind-mount", field: "volumes[0].source",
        reason: expect.stringContaining("/mnt/media") }),
      expect.objectContaining({ severity: "block", kind: "bind-mount", field: "volumes[1].source" }),
      expect.objectContaining({ severity: "warning", kind: "bind-mount", field: "volumes[2].source" }),
      expect.objectContaining({ severity: "block", kind: "bind-mount", field: "volumes[3].source" }),
    ]));
  });

  it("blocks named, external and anonymous data volumes that live outside replication", () => {
    const deps = scan(`
services:
  jellyfin:
    image: jellyfin/jellyfin
    volumes:
      - appdata:/config
      - shared:/shared
      - /var/lib/app
      - /tmp
volumes:
  appdata:
  shared:
    external: true
`);
    expect(deps).toEqual(expect.arrayContaining([
      expect.objectContaining({ severity: "block", kind: "named-volume", field: "volumes[0].source" }),
      expect.objectContaining({ severity: "block", kind: "external-volume", field: "volumes[1].source" }),
      expect.objectContaining({ severity: "block", kind: "named-volume", field: "volumes[2].source" }),
    ]));
    expect(deps.some(dep => dep.field === "volumes[3].source")).toBe(false);
  });

  it("blocks external database hosts and URLs without leaking credentials", () => {
    const deps = scan(`
services:
  jellyfin:
    image: jellyfin/jellyfin
    environment:
      - DATABASE_URL=postgres://app:hunter2@192.168.1.50:5432/app
      - DB_HOST=db.example.com
      - MYSQL_HOST=localhost
      - CACHE_URL=redis://cache:6379
  cache:
    image: redis
`);
    const blocks = deps.filter(dep => dep.severity === "block");
    expect(blocks.map(dep => dep.field)).toEqual(expect.arrayContaining([
      "environment.DATABASE_URL", "environment.DB_HOST", "environment.MYSQL_HOST",
    ]));
    expect(JSON.stringify(deps)).not.toContain("hunter2");
    expect(deps.some(dep => dep.field === "environment.CACHE_URL")).toBe(false);
  });

  it("interpolates stack env, blocks unresolved variables and external env files", () => {
    const deps = scan(`
services:
  jellyfin:
    image: jellyfin/jellyfin
    env_file:
      - /etc/jellyfin.env
    volumes:
      - \${MEDIA_ROOT}:/media
      - \${MISSING_ROOT}:/missing
`, { MEDIA_ROOT: "/mnt/media" });
    expect(deps).toEqual(expect.arrayContaining([
      expect.objectContaining({ severity: "block", kind: "env-file", field: "env_file[0]" }),
      expect.objectContaining({ severity: "block", kind: "bind-mount", field: "volumes[0].source",
        reason: expect.stringContaining("/mnt/media") }),
      expect.objectContaining({ severity: "block", kind: "unresolved", field: "volumes[1].source" }),
    ]));
  });

  it("blocks an app whose compose file itself is outside the replicated roots", () => {
    const deps = scanExternalDependencies({
      replicatedRoots: ["/DATA/Files"],
      apps: [{ appId: "jellyfin", composePath: "/DATA/AppData/jellyfin/docker-compose.yml",
        composeContent: "services:\n  jellyfin:\n    image: jellyfin/jellyfin\n", env: {} }],
    });
    expect(deps).toContainEqual(expect.objectContaining({
      severity: "block", field: "composePath",
    }));
  });

  it("fails closed on unparseable compose instead of assuming stateless", () => {
    const deps = scan("services: [unclosed");
    expect(deps).toContainEqual(expect.objectContaining({
      severity: "block", kind: "unreadable-compose",
    }));
  });
});
