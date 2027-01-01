import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HaConfigStore, loadReconciledHaConfig, parseHaConfig, type HaConfig } from "../config";
import {
  haConfigCoversAppFolders, planDefaultHaDatasets, reconcileHaConfigDatasets,
} from "../dataset-plan";
import { scanExternalDependencies } from "../preflight-collector";

const labRoots = { filesRoot: "/DATA", stacksRoot: "/stacks", appDataRoot: "/DATA/AppData" };

function oldConfig(): HaConfig {
  return parseHaConfig({
    version: 1,
    peerEndpoint: { host: "172.28.0.6", port: 47821 },
    localEndpoint: { host: "172.28.0.5", port: 47821 },
    peerNodeId: randomUUID(),
    datasets: [
      { datasetId: "homeio-db", kind: "database-checkpoint", consistency: "logical-dump", maxSpoolBytes: 1024 },
      { datasetId: "files", kind: "files", consistency: "quiesced", maxSpoolBytes: 1024 },
    ],
    sourceRoots: { files: "/DATA" },
    stagingRoots: { "homeio-db": "/ha/staging/homeio-db", files: "/ha/staging/files" },
    planDigest: "a".repeat(64),
    layoutDigest: "b".repeat(64),
    maxBundleBytes: 1024,
    replicationIntervalMinutes: 15,
    automaticFailover: false,
  });
}

describe("automatic copied folders", () => {
  it("fresh lab setup copies database, files (incl. app data) and app stacks", () => {
    const plan = planDefaultHaDatasets({ ...labRoots, stagingRoot: "/ha/staging" });
    expect(plan.datasets.map((d) => d.datasetId)).toEqual(["homeio-db", "files", "app-stacks"]);
    expect(plan.sourceRoots).toEqual({ files: "/DATA", "app-stacks": "/stacks" });
    // App data sits inside the files folder in the lab, so it is covered.
    expect(plan.coveredBy["app-data"]).toBe("files");
    expect(plan.stagingRoots["app-stacks"]).toBe("/ha/staging/app-stacks");
  });

  it("separate folders each get their own dataset", () => {
    const plan = planDefaultHaDatasets({
      filesRoot: "/srv/files", stacksRoot: "/srv/stacks", appDataRoot: "/srv/app-data",
      stagingRoot: "/ha/staging",
    });
    expect(plan.datasets.map((d) => d.datasetId))
      .toEqual(["homeio-db", "files", "app-stacks", "app-data"]);
    expect(plan.sourceRoots["app-data"]).toBe("/srv/app-data");
  });

  it("stacks and app data in one folder (native default) copy once", () => {
    const plan = planDefaultHaDatasets({
      filesRoot: "/DATA", stacksRoot: "/DATA/AppData", appDataRoot: "/DATA/AppData",
      stagingRoot: "/ha/staging",
    });
    expect(plan.datasets.map((d) => d.datasetId)).toEqual(["homeio-db", "files"]);
    expect(plan.coveredBy["app-stacks"]).toBe("files");
    expect(plan.coveredBy["app-data"]).toBe("files");
  });

  it("an already-approved database+files setup gains app stacks without re-joining", () => {
    const before = oldConfig();
    expect(haConfigCoversAppFolders(before, labRoots)).toBe(false);
    const reconciled = reconcileHaConfigDatasets(before, labRoots);
    expect(reconciled?.added).toEqual(["app-stacks"]);
    const after = reconciled!.config;
    expect(after.datasets.map((d) => d.datasetId)).toEqual(["homeio-db", "files", "app-stacks"]);
    expect(after.sourceRoots["app-stacks"]).toBe("/stacks");
    expect(after.stagingRoots["app-stacks"]).toBe("/ha/staging/app-stacks");
    // Approval digests stay put so both computers still agree.
    expect(after.planDigest).toBe(before.planDigest);
    expect(after.layoutDigest).toBe(before.layoutDigest);
    expect(haConfigCoversAppFolders(after, labRoots)).toBe(true);
    // Idempotent: loading again changes nothing, and both computers
    // upgrading the same saved setup converge on the same dataset set.
    expect(reconcileHaConfigDatasets(after, labRoots)).toBeNull();
    const other = reconcileHaConfigDatasets(oldConfig(), labRoots)!.config;
    expect(other.datasets).toEqual(after.datasets);
    expect(other.sourceRoots).toEqual(after.sourceRoots);
  });

  it("a memos compose file in the stacks folder passes the copy checks after upgrade", () => {
    const after = reconcileHaConfigDatasets(oldConfig(), labRoots)!.config;
    const findings = scanExternalDependencies({
      replicatedRoots: Object.values(after.sourceRoots),
      apps: [{
        appId: "memos",
        composePath: "/stacks/memos/docker-compose.yml",
        composeContent: "services:\n  memos:\n    image: memos:latest\n    volumes:\n      - /DATA/AppData/memos:/var/opt/memos\n",
        env: {},
      }],
    });
    expect(findings.filter((f) => f.severity === "block")).toEqual([]);
    // Before the upgrade the same app blocked copying.
    const before = scanExternalDependencies({
      replicatedRoots: ["/DATA"],
      apps: [{
        appId: "memos",
        composePath: "/stacks/memos/docker-compose.yml",
        composeContent: "services:\n  memos:\n    image: memos:latest\n",
        env: {},
      }],
    });
    expect(before.some((f) => f.severity === "block" &&
      f.reason.includes("/stacks/memos/docker-compose.yml"))).toBe(true);
  });
});

describe("saved setup upgrade on load", () => {
  let root: string;
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "homeio-ha-dataset-plan-")); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it("persists the upgraded set and creates the new folders", async () => {
    const files = join(root, "files");
    const stacks = join(root, "stacks");
    const appData = join(root, "app-data");
    const staging = join(root, "staging");
    await mkdir(files, { recursive: true });
    const store = new HaConfigStore(join(root, "config"));
    await store.save(parseHaConfig({
      ...oldConfig(),
      sourceRoots: { files },
      stagingRoots: {
        "homeio-db": join(staging, "homeio-db"), files: join(staging, "files"),
      },
    }));
    const loaded = await loadReconciledHaConfig(store, {
      filesRoot: files, stacksRoot: stacks, appDataRoot: appData,
    });
    expect(loaded?.datasets.map((d) => d.datasetId))
      .toEqual(["homeio-db", "files", "app-stacks", "app-data"]);
    const saved = JSON.parse(
      await readFile(join(root, "config", "config.json"), "utf8"),
    ) as HaConfig;
    expect(saved.datasets.map((d) => d.datasetId))
      .toEqual(["homeio-db", "files", "app-stacks", "app-data"]);
    // Folders were created so checks/copy can measure them.
    await writeFile(join(stacks, "probe"), "ok");
    await writeFile(join(appData, "probe"), "ok");
    // Second load is a no-op.
    const again = await loadReconciledHaConfig(store, {
      filesRoot: files, stacksRoot: stacks, appDataRoot: appData,
    });
    expect(again).toEqual(loaded);
  });
});
