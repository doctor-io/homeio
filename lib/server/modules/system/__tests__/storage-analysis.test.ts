import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, symlink, link, lstat, rm, readFile, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { scanStorage, validAnalysisPath } from "../storage-analysis-scan";
import { createStorageAnalysisJobs } from "../storage-analysis";
import type { StorageAnalysisResult } from "@/lib/shared/contracts/storage-analysis";

let root: string;
const controller = () => new AbortController();
const scan = (parts: string[] = [], options: Partial<Parameters<typeof scanStorage>[2]> = {}) =>
  scanStorage(root, parts, { signal: controller().signal, ...options });
const bytes = async (name: string) => (await lstat(path.join(root, name))).blocks * 512;

describe.skipIf(process.platform !== "linux")("storage analysis scanner", () => {
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "homeio-storage-"));
    await mkdir(path.join(root, "AppData"));
    await mkdir(path.join(root, "Backups"));
    await writeFile(path.join(root, "AppData", "large"), Buffer.alloc(64 * 1024, 1));
    await writeFile(path.join(root, "Backups", "archive"), Buffer.alloc(8192, 2));
    await writeFile(path.join(root, "readme"), "metadata only");
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it("reports allocated bytes sorted by folder and separate top-level files", async () => {
    const result = await scan();
    expect(result.folders.map((folder) => folder.name)).toEqual(["AppData", "Backups"]);
    expect(result.folders[0].bytes).toBe(await bytes("AppData") + await bytes("AppData/large"));
    expect(result.filesBytes).toBe(await bytes("readme"));
    expect(result.totalBytes).toBe(result.filesBytes + result.folders.reduce((sum, folder) => sum + folder.bytes, 0));
    expect(result.limit).toBeNull();
    expect(result.entriesScanned).toBe(5);
  });
  it("drills down only into a relative managed folder", async () => {
    const result = await scan(["AppData"]);
    expect(result.path).toEqual(["AppData"]);
    expect(result.totalBytes).toBe(await bytes("AppData/large"));
    expect(result.filesCount).toBe(1);
  });
  it("does not follow symlinks or shared views", async () => {
    await symlink("/", path.join(root, "outside"));
    await symlink(path.join(root, "AppData"), path.join(root, "alias"));
    await mkdir(path.join(root, ".Network"));
    await mkdir(path.join(root, ".Shared"));
    const result = await scan();
    expect(result.skipped.links).toBe(2);
    expect(result.skipped.mounts).toBe(2);
    expect(result.folders.map((f) => f.name)).toEqual(["AppData", "Backups"]);
    await expect(scan(["outside"])).rejects.toThrow();
    await expect(scan([".Network"])).rejects.toThrow();
  });
  it("skips nested mount points, even same-device bind mounts", async () => {
    const mountInfo = (await readFile("/proc/self/mountinfo", "utf8")) +
      `999999 1 0:1 / ${root}/Backups rw - ext4 /dev/fake rw\n`;
    const result = await scan([], { mountInfo });
    expect(result.skipped.mounts).toBe(1);
    expect(result.folders.map((f) => f.name)).toEqual(["AppData"]);
    await expect(scan(["Backups"], { mountInfo })).rejects.toThrow();
  });
  it("refuses a known network root before scanning", async () => {
    const mountInfo = (await readFile("/proc/self/mountinfo", "utf8")) +
      `999999 1 0:1 / ${root} rw - nfs4 fake:/share rw\n`;
    await expect(scan([], { mountInfo })).rejects.toThrow("Only local");
    await expect(scan([], { mountInfo: "" })).rejects.toThrow("Only local");
  });
  it("counts hard-linked blocks once and uses allocated rather than apparent size", async () => {
    await link(path.join(root, "AppData", "large"), path.join(root, "Backups", "hard-link"));
    await writeFile(path.join(root, "sparse"), "");
    await truncate(path.join(root, "sparse"), 1024 ** 3);
    const result = await scan();
    expect(result.skipped.hardLinks).toBe(1);
    expect(result.filesBytes).toBe(await bytes("readme") + await bytes("sparse"));
    expect(result.totalBytes).toBe(await bytes("AppData") + await bytes("AppData/large") +
      await bytes("Backups") + await bytes("Backups/archive") + result.filesBytes);
  });
  it("returns bounded partial results", async () => {
    const result = await scan([], { maxEntries: 2 });
    expect(result.limit).toBe("entries");
    expect(result.entriesScanned).toBe(2);
    expect(result.totalBytes).toBe(result.filesBytes + result.otherFolderBytes + result.folders.reduce((n, f) => n + f.bytes, 0));
  });
  it("honors cancellation and never returns a completed scan", async () => {
    const abort = controller();
    await expect(scan([], { signal: abort.signal, onProgress: () => abort.abort() })).rejects.toThrow();
  });
  it("refuses root and invalid relative paths", async () => {
    await expect(scanStorage("/", [], { signal: controller().signal })).rejects.toThrow();
    for (const parts of [[".."], ["."], ["/etc"], ["a/b"], ["a\0b"], [""], [".Shared"], Array(33).fill("x")]) {
      expect(validAnalysisPath(parts)).toBe(false);
      await expect(scan(parts)).rejects.toThrow();
    }
  });
  it("bounds the response while preserving total bytes", async () => {
    await Promise.all(Array.from({ length: 105 }, (_, i) => mkdir(path.join(root, `folder-${i}`))));
    const result = await scan();
    expect(result.folders).toHaveLength(100);
    expect(result.otherFolderCount).toBe(7);
    expect(result.totalBytes).toBe(result.filesBytes + result.otherFolderBytes + result.folders.reduce((n, f) => n + f.bytes, 0));
  });
});

const sample: StorageAnalysisResult = {
  path: [], totalBytes: 4, folders: [], filesBytes: 4, filesCount: 1,
  otherFolderBytes: 0, otherFolderCount: 0, entriesScanned: 1,
  skipped: { links: 0, mounts: 0, unreadable: 0, special: 0, depthLimited: 0, hardLinks: 0 },
  limit: null, completedAt: "2026-12-28T00:00:00Z",
};

describe("storage analysis jobs", () => {
  it("runs only one job and isolates session access", async () => {
    let finish!: (result: StorageAnalysisResult) => void;
    const jobs = createStorageAnalysisJobs(() => new Promise((resolve) => { finish = resolve; }));
    expect(jobs.get("a")).toBeNull();
    const job = jobs.start("a", []);
    expect(jobs.get("b")).toBeNull();
    expect(() => jobs.cancel("b", job.id)).toThrow("Scan not found");
    expect(() => jobs.start("b", [])).toThrow("already running");
    await Promise.resolve();
    finish(sample);
    await vi.waitFor(() => expect(jobs.get("a")?.status).toBe("completed"));
    expect(jobs.get("a")?.result).toEqual(sample);
  });
  it("holds the slot until a cancelled job actually exits", async () => {
    let finish!: (result: StorageAnalysisResult) => void;
    const jobs = createStorageAnalysisJobs(() => new Promise((resolve) => { finish = resolve; }));
    const job = jobs.start("a", []);
    expect(jobs.cancel("a", job.id).status).toBe("cancelling");
    expect(() => jobs.start("a", [])).toThrow();
    await Promise.resolve();
    finish(sample);
    await vi.waitFor(() => expect(jobs.get("a")?.status).toBe("cancelled"));
    expect(jobs.get("a")?.result).toBeNull();
    expect(jobs.start("a", []).status).toBe("running");
  });
  it("redacts internal errors and expires results", async () => {
    const jobs = createStorageAnalysisJobs(async () => { throw new Error("/private/data"); }, 1000);
    jobs.start("a", []);
    await vi.waitFor(() => expect(jobs.get("a")?.status).toBe("failed"));
    expect(jobs.get("a")?.error).toBe("Unable to scan this folder.");
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2000);
    expect(jobs.get("a")).toBeNull();
  });
});
