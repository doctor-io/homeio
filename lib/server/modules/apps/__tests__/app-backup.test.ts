import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const roots = vi.hoisted(() => ({ stacks: "", data: "", backups: "" }));
vi.mock("@/lib/server/storage/data-root", () => ({
  resolveStoreStacksRoot: () => roots.stacks,
  resolveStoreAppDataRoot: () => roots.data,
}));
vi.mock("@/lib/server/modules/system/backup-service", () => ({
  resolveManagedBackupRoot: () => roots.backups,
  withBackupLock: async (work: () => Promise<unknown>) => work(),
}));
vi.mock("@/lib/server/modules/apps/operations", () => ({ withAppHeld: async (_id: string, work: () => Promise<unknown>) => work() }));
vi.mock("@/lib/server/modules/apps/stacks-repository", () => ({ findInstalledStackByAppId: vi.fn() }));
vi.mock("@/lib/server/modules/system/update-service", () => ({ isContainerRuntime: () => false }));
vi.mock("@/lib/server/modules/docker/engine", () => ({ dockerCall: vi.fn() }));
import { findInstalledStackByAppId } from "../stacks-repository";
import { dockerCall } from "@/lib/server/modules/docker/engine";
import { declaredMounts, listAppBackups, openAppBackup, runAppBackup, validateColdContainers } from "../app-backup";
import * as platformBackup from "@/lib/server/platform/backup";

let root: string;
let dataDir: string;
let composePath: string;
let raw: string;
let container: { Id: string; State: string; Labels: Record<string, string>; Mounts: { Type: string; Source: string; Destination: string }[] };
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "homeio-app-backup-"));
  roots.stacks = path.join(root, "stacks");
  roots.data = path.join(root, "data");
  roots.backups = path.join(root, "backups");
  dataDir = path.join(roots.data, "demo");
  composePath = path.join(roots.stacks, "demo", "docker-compose.yml");
  await Promise.all([mkdir(dataDir, { recursive: true }), mkdir(path.dirname(composePath), { recursive: true }), mkdir(roots.backups)]);
  raw = `services:\n  app:\n    image: example/app\n    volumes:\n      - "${dataDir}:/data"\n`;
  await writeFile(composePath, raw);
  await writeFile(path.join(path.dirname(composePath), ".env"), "APP_PASSWORD=example");
  await writeFile(path.join(dataDir, "payload.txt"), "APP_DATA_CONTENT");
  await writeFile(path.join(roots.data, "unrelated.txt"), "UNRELATED_CONTENT");
  vi.mocked(findInstalledStackByAppId).mockResolvedValue({ appId: "demo", stackName: "demo", composePath, status: "installed" } as Awaited<ReturnType<typeof findInstalledStackByAppId>>);
  container = { Id: "demo", State: "exited", Labels: { "com.docker.compose.project": "demo", "com.docker.compose.project.config_files": composePath, "com.docker.compose.service": "app" }, Mounts: [{ Type: "bind", Source: dataDir, Destination: "/data" }] };
  vi.mocked(dockerCall).mockImplementation(async () => ({ statusCode: 200, body: JSON.stringify([container]) }));
});
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

describe("cold per-app backup", () => {
  it("creates a real gzip archive with configuration and only selected app data", async () => {
    const backup = await runAppBackup("demo");
    const filename = path.join(roots.backups, "app-backups", "demo", backup.id + ".tar.gz");
    const content = gunzipSync(await readFile(filename)).toString("utf8");
    expect(content).toContain("APP_DATA_CONTENT");
    expect(content).toContain("APP_PASSWORD=example");
    expect(content).toContain("docker-compose.yml");
    expect(content).not.toContain("UNRELATED_CONTENT");
    expect((await stat(filename)).mode & 0o777).toBe(0o600);
    expect(await listAppBackups("demo")).toEqual([backup]);
    const opened = await openAppBackup("demo", backup.id);
    const chunks: Buffer[] = [];
    for await (const chunk of opened.stream) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks)).toEqual(await readFile(filename));
  });
  it("blocks running apps and unsupported declared mounts", async () => {
    container.State = "running";
    await expect(runAppBackup("demo")).rejects.toThrow("Stop the entire app");
    expect(() => declaredMounts("services: {app: {volumes: ['named:/data']}}", "demo", dataDir)).toThrow();
    expect(() => declaredMounts("services: {app: {volumes: ['/outside:/data']}}", "demo", dataDir)).toThrow();
    expect(() => declaredMounts("include: [other.yml]\nservices: {app: {}}", "demo", dataDir)).toThrow();
  });
  it("refuses running containers that share the data root", async () => {
    const foreign = { ...container, Id: "foreign", State: "running", Labels: {}, Mounts: [{ Type: "bind", Source: roots.data, Destination: "/other" }] };
    await expect(validateColdContainers([container, foreign], "demo", composePath, dataDir, declaredMounts(raw, "demo", dataDir))).rejects.toThrow("shares this app");
  });
  it("does not publish corrupt archives and cleans temporary files", async () => {
    vi.spyOn(platformBackup, "createColdAppArchive").mockImplementationOnce(async (archive) => { await writeFile(archive, "corrupt"); });
    await expect(runAppBackup("demo")).rejects.toThrow();
    expect(await listAppBackups("demo")).toEqual([]);
    expect((await readdir(roots.backups)).some((name) => name.startsWith(".tmp-"))).toBe(false);
  });
  it("refuses symlinks and non-private download files", async () => {
    const backup = await runAppBackup("demo");
    const filename = path.join(roots.backups, "app-backups", "demo", backup.id + ".tar.gz");
    await chmod(filename, 0o644);
    await expect(openAppBackup("demo", backup.id)).rejects.toThrow();
    await rm(filename);
    await symlink(path.join(dataDir, "payload.txt"), filename);
    await expect(openAppBackup("demo", backup.id)).rejects.toThrow();
    await expect(openAppBackup("demo", "../secret")).rejects.toThrow();
  });
});
