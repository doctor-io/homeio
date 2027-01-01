import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { planDefaultHaDatasets } from "../dataset-plan";
import {
  receiveDataset, sendDataset, type DatasetTransferStats,
} from "../dataset-stream";
import { materializeDataset } from "../materialize";
import type { ManifestScope } from "../replica-manifest";
import { ReplicationBudget } from "../resource-budget";
import { consumeSourceInventory } from "../source-inventory";
import { runHaInventory } from "@/lib/server/platform/ha-inventory";
import { inspectManagedRoot } from "../storage-measure";

/**
 * Dataset-level simulation of real app layouts. This is NOT live-container
 * testing: no Docker, database or app process runs. It proves the folders
 * Homeio copies automatically (app stacks, app data, files) carry each
 * app's compose file, settings and data through the real inventory,
 * incremental transfer and materialize code, including reuse of unchanged
 * files, recopying changed files and dropping deleted files.
 */

const APPS = [
  {
    id: "immich",
    data: ["library/upload/photo-1.jpg", "thumbs/photo-1.webp", "backups/immich.sql"],
    files: ["Photos/2026/family.jpg"],
  },
  {
    id: "nextcloud",
    data: ["config/config.php", "data/albin/files/notes.txt", "data/appdata/preview.png"],
    files: ["Documents/tax-2026.pdf"],
  },
  {
    id: "vaultwarden",
    data: ["db.sqlite3", "rsa_key.pem", "attachments/item-1/secret.txt"],
    files: ["Documents/passwords-export-note.txt"],
  },
  {
    id: "jellyfin",
    data: ["config/system.xml", "metadata/library.db", "cache/temp-image.jpg"],
    files: ["Media/Movies/example.mkv"],
  },
  {
    id: "open-webui",
    data: ["webui.db", "uploads/document.txt", "vector_db/index.bin"],
    files: ["Documents/research.md"],
  },
  {
    id: "myspeed",
    data: ["myspeed.db", "config.json"],
    files: ["Documents/speed-history.csv"],
  },
  {
    id: "anythingllm",
    data: ["storage/documents/guide.txt", "storage/vector-db/index.bin", "storage/anythingllm.db"],
    files: ["Documents/manual.pdf"],
  },
  {
    id: "memos",
    data: ["memos_prod.db", "assets/image.png"],
    files: ["Notes/daily.md"],
  },
] as const;

let root: string;
let stacks: string;
let appData: string;
let files: string;
let sequence = 0;

const clusterId = randomUUID();
const sourceNodeId = randomUUID();
const targetNodeId = randomUUID();

async function write(rootPath: string, relative: string, content: string) {
  const path = join(rootPath, relative);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, content, { mode: 0o600 });
}

async function buildLayouts() {
  for (const app of APPS) {
    await write(stacks, `${app.id}/docker-compose.yml`,
      `services:\n  ${app.id}:\n    image: example/${app.id}:latest\n    env_file: .env\n`);
    await write(stacks, `${app.id}/.env`, `APP_NAME=${app.id}\nTZ=America/Toronto\n`);
    for (const relative of app.data) {
      await write(appData, `${app.id}/${relative}`, `${app.id} data: ${relative}\n`);
    }
    for (const relative of app.files) {
      await write(files, relative, `${app.id} user file: ${relative}\n`);
    }
  }
}

type Copied = {
  staging: string;
  destination: string;
  manifest: string;
  sendStats: DatasetTransferStats;
  receiveStats: DatasetTransferStats;
};

async function copyDataset(
  source: string,
  datasetId: string,
  previous?: Copied,
): Promise<Copied> {
  sequence += 1;
  const label = `${datasetId}-${sequence}`;
  const spoolPath = join(root, "spool", label);
  const stagingPath = join(root, "staging", label);
  const destinationPath = join(root, "destination", label);
  for (const path of [spoolPath, stagingPath, destinationPath]) {
    await mkdir(path, { recursive: true, mode: 0o700 });
  }
  const signal = new AbortController().signal;
  const sourceRoot = await inspectManagedRoot(source);
  const spool = await inspectManagedRoot(spoolPath);
  const limits = {
    entries: 1_000,
    spoolBytes: 16 * 1024 * 1024,
    bytesPerSecond: 128 * 1024 * 1024,
    children: 1_000,
    reserveBytes: 0,
  };
  await runHaInventory(sourceRoot, spool, limits, signal);
  const scope: ManifestScope = {
    version: 1,
    clusterId,
    sourceNodeId,
    targetNodeId,
    generation: 2,
    checkpointId: randomUUID(),
    previousCheckpointDigest: null,
    planDigest: "b".repeat(64),
    datasetId,
  };
  const summary = await consumeSourceInventory({
    spool, scope, signal, maxSpoolBytes: limits.spoolBytes,
  });
  const offer = { scope, summary, maxSpoolBytes: limits.spoolBytes };
  const chunks: Buffer[] = [];
  let sendStats: DatasetTransferStats | undefined;
  let receiveStats: DatasetTransferStats | undefined;
  const previousManifest = previous
    ? await readFile(join(previous.staging, "manifest.ndjson"))
    : null;

  await new ReplicationBudget(128 * 1024 * 1024).run(signal, async () => {}, (gate) =>
    sendDataset({
      root: sourceRoot,
      spool,
      offer,
      gate,
      signal,
      previousManifest: previousManifest ? Readable.from([previousManifest]) : undefined,
      onStats: (stats) => { sendStats = stats; },
      write: async (bytes) => { chunks.push(Buffer.from(bytes)); },
    }));
  const staging = await inspectManagedRoot(stagingPath);
  const previousRoot = previous
    ? await inspectManagedRoot(previous.staging)
    : undefined;
  await new ReplicationBudget(128 * 1024 * 1024).run(signal, async () => {}, (gate) =>
    receiveDataset({
      stream: Readable.from(chunks),
      directory: staging,
      offer,
      gate,
      signal,
      previousDirectory: previousRoot,
      onStats: (stats) => { receiveStats = stats; },
    }));
  const destination = await inspectManagedRoot(destinationPath);
  await new ReplicationBudget(128 * 1024 * 1024).run(signal, async () => {}, (gate) =>
    materializeDataset({
      staging,
      destination,
      scope,
      expectedSummary: summary,
      maxSpoolBytes: limits.spoolBytes,
      gate,
      signal,
      ownership: "current-user",
    }));
  return {
    staging: stagingPath,
    destination: destinationPath,
    manifest: await readFile(join(stagingPath, "manifest.ndjson"), "utf8"),
    sendStats: sendStats!,
    receiveStats: receiveStats!,
  };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "homeio-ha-real-apps-"));
  stacks = join(root, "source", "stacks");
  appData = join(root, "source", "app-data");
  files = join(root, "source", "files");
  for (const path of [stacks, appData, files]) {
    await mkdir(path, { recursive: true, mode: 0o700 });
  }
  sequence = 0;
  await buildLayouts();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("real app layouts through automatic copied folders", () => {
  it("plans separate stacks/app-data/files datasets, and lab coverage without double-copying", () => {
    const separate = planDefaultHaDatasets({
      filesRoot: files,
      stacksRoot: stacks,
      appDataRoot: appData,
      stagingRoot: join(root, "staging-plan"),
    });
    expect(separate.datasets.map((dataset) => dataset.datasetId))
      .toEqual(["homeio-db", "files", "app-stacks", "app-data"]);

    const lab = planDefaultHaDatasets({
      filesRoot: "/DATA",
      stacksRoot: "/stacks",
      appDataRoot: "/DATA/AppData",
      stagingRoot: "/ha-staging",
    });
    expect(lab.datasets.map((dataset) => dataset.datasetId))
      .toEqual(["homeio-db", "files", "app-stacks"]);
    expect(lab.coveredBy["app-data"]).toBe("files");
    expect(lab.sourceRoots["app-stacks"]).toBe("/stacks");
  });

  it("copies compose, settings, app data and user files for every app", async () => {
    const copiedStacks = await copyDataset(stacks, "app-stacks");
    const copiedData = await copyDataset(appData, "app-data");
    const copiedFiles = await copyDataset(files, "files");

    for (const app of APPS) {
      expect(copiedStacks.manifest).toContain(`${app.id}/docker-compose.yml`);
      expect(copiedStacks.manifest).toContain(`${app.id}/.env`);
      expect(await readFile(
        join(copiedStacks.destination, app.id, "docker-compose.yml"), "utf8",
      )).toContain(`image: example/${app.id}:latest`);
      expect(await readFile(join(copiedStacks.destination, app.id, ".env"), "utf8"))
        .toContain(`APP_NAME=${app.id}`);
      for (const relative of app.data) {
        expect(copiedData.manifest).toContain(`${app.id}/${relative}`);
        expect(await readFile(join(copiedData.destination, app.id, relative), "utf8"))
          .toBe(`${app.id} data: ${relative}\n`);
      }
      for (const relative of app.files) {
        expect(copiedFiles.manifest).toContain(relative);
        expect(await readFile(join(copiedFiles.destination, relative), "utf8"))
          .toBe(`${app.id} user file: ${relative}\n`);
      }
    }
    expect(copiedStacks.sendStats.transferredFiles).toBe(APPS.length * 2);
    expect(copiedData.sendStats.reusedFiles).toBe(0);
    expect(copiedFiles.receiveStats.transferredFiles)
      .toBe(APPS.reduce((total, app) => total + app.files.length, 0));
  });

  it("reuses unchanged files, recopies changed files and drops deletions", async () => {
    const firstStacks = await copyDataset(stacks, "app-stacks");
    const firstData = await copyDataset(appData, "app-data");
    const firstFiles = await copyDataset(files, "files");

    await write(stacks, "memos/docker-compose.yml",
      "services:\n  memos:\n    image: example/memos:latest\n    ports: ['5230:5230']\n");
    await write(appData, "vaultwarden/db.sqlite3", "vaultwarden data: changed database\n");
    await write(appData, "immich/library/upload/photo-1.jpg", "immich data: changed photo\n");
    await write(files, "Notes/daily.md", "memos user file: changed note\n");
    await rm(join(appData, "jellyfin/cache/temp-image.jpg"));
    await rm(join(appData, "anythingllm/storage/documents/guide.txt"));
    await rm(join(files, "Documents/speed-history.csv"));

    const secondStacks = await copyDataset(stacks, "app-stacks", firstStacks);
    const secondData = await copyDataset(appData, "app-data", firstData);
    const secondFiles = await copyDataset(files, "files", firstFiles);

    expect(secondStacks.sendStats).toMatchObject({
      transferredFiles: 1, reusedFiles: APPS.length * 2 - 1,
    });
    expect(secondStacks.receiveStats).toEqual(secondStacks.sendStats);
    expect(await readFile(
      join(secondStacks.destination, "memos/docker-compose.yml"), "utf8",
    )).toContain("5230:5230");

    expect(secondData.sendStats.transferredFiles).toBe(2);
    expect(secondData.sendStats.reusedFiles).toBeGreaterThan(10);
    expect(secondData.receiveStats).toEqual(secondData.sendStats);
    expect(await readFile(
      join(secondData.destination, "vaultwarden/db.sqlite3"), "utf8",
    )).toBe("vaultwarden data: changed database\n");
    await expect(readFile(
      join(secondData.destination, "jellyfin/cache/temp-image.jpg"), "utf8",
    )).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(
      join(secondData.destination, "anythingllm/storage/documents/guide.txt"), "utf8",
    )).rejects.toMatchObject({ code: "ENOENT" });
    expect(secondData.manifest).not.toContain("jellyfin/cache/temp-image.jpg");

    expect(secondFiles.sendStats.transferredFiles).toBe(1);
    expect(secondFiles.sendStats.reusedFiles).toBeGreaterThan(0);
    expect(await readFile(join(secondFiles.destination, "Notes/daily.md"), "utf8"))
      .toBe("memos user file: changed note\n");
    await expect(readFile(
      join(secondFiles.destination, "Documents/speed-history.csv"), "utf8",
    )).rejects.toMatchObject({ code: "ENOENT" });
  });
});
