import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/modules/auth/api", () => ({
  requireApiSession: vi.fn(async () => ({ session: {}, response: null })),
}));

vi.mock("@/lib/server/modules/files/service", () => ({
  FileServiceError: class FileServiceError extends Error {},
  resolveDownloadableFolderAbsolutePath: vi.fn(),
}));

import { GET } from "@/app/api/v1/files/zip/route";
import { resolveDownloadableFolderAbsolutePath } from "@/lib/server/modules/files/service";

describe("GET /api/v1/files/zip", () => {
  let tempDir = "";
  const originalPath = process.env.PATH;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "home-server-zip-"));
    await mkdir(path.join(tempDir, "Photos"));
    await writeFile(path.join(tempDir, "Photos", "a.txt"), "hello");
    vi.mocked(resolveDownloadableFolderAbsolutePath).mockResolvedValue({
      root: tempDir,
      folderName: "Photos",
      parentAbsolutePath: tempDir,
    } as never);
  });

  afterEach(async () => {
    process.env.PATH = originalPath;
    await rm(tempDir, { recursive: true, force: true });
  });

  const request = () =>
    new NextRequest("http://localhost/api/v1/files/zip?path=Photos");

  it("streams a valid zip of the folder", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toContain('"Photos.zip"');

    const zipFile = path.join(tempDir, "out.zip");
    await writeFile(zipFile, Buffer.from(await response.arrayBuffer()));
    const listing = execFileSync("unzip", ["-l", zipFile]).toString();
    expect(listing).toContain("Photos/a.txt");
  });

  it("answers 500 instead of an empty 200 when zip cannot start", async () => {
    process.env.PATH = "/nonexistent";
    const response = await GET(request());
    expect(response.status).toBe(500);
    expect(((await response.json()) as { code: string }).code).toBe("internal_error");
  });
});
