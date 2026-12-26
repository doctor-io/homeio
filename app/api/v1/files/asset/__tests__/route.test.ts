import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/modules/files/service", () => ({
  FileServiceError: class FileServiceError extends Error {
    code: string;
    statusCode: number;

    constructor(
      message: string,
      options?: { code?: string; statusCode?: number },
    ) {
      super(message);
      this.code = options?.code ?? "internal_error";
      this.statusCode = options?.statusCode ?? 500;
    }
  },
  readFileForViewer: vi.fn(),
  resolveReadableFileAbsolutePath: vi.fn(),
}));

import { GET } from "@/app/api/v1/files/asset/route";
import {
  FileServiceError,
  readFileForViewer,
  resolveReadableFileAbsolutePath,
} from "@/lib/server/modules/files/service";

describe("GET /api/v1/files/asset", () => {
  let tempDir = "";
  let assetFile = "";

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "home-server-asset-"));
    assetFile = path.join(tempDir, "photo.png");
    await writeFile(assetFile, Buffer.from([1, 2, 3, 4]));
  });

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("requires path query parameter", async () => {
    const response = await GET(
      new NextRequest("http://localhost/api/v1/files/asset"),
    );
    const json = (await response.json()) as { code: string };

    expect(response.status).toBe(400);
    expect(json.code).toBe("invalid_path");
  });

  it("returns 415 for unsupported preview modes", async () => {
    vi.mocked(readFileForViewer).mockResolvedValueOnce({
      root: "/",
      path: "Documents/notes.txt",
      name: "notes.txt",
      ext: "txt",
      mode: "text",
      mimeType: "text/plain; charset=utf-8",
      sizeBytes: 5,
      modifiedAt: "2026-02-26T12:00:00.000Z",
      mtimeMs: 1,
      content: "hello",
    });

    const response = await GET(
      new NextRequest("http://localhost/api/v1/files/asset?path=Documents/notes.txt"),
    );
    const json = (await response.json()) as { code: string };

    expect(response.status).toBe(415);
    expect(json.code).toBe("unsupported_file");
  });

  it("streams image asset content", async () => {
    vi.mocked(readFileForViewer).mockResolvedValueOnce({
      root: "/",
      path: "Media/photo.png",
      name: "photo.png",
      ext: "png",
      mode: "image",
      mimeType: "image/png",
      sizeBytes: 4,
      modifiedAt: "2026-02-26T12:00:00.000Z",
      mtimeMs: 5,
      content: null,
    });
    vi.mocked(resolveReadableFileAbsolutePath).mockResolvedValueOnce({
      root: "/",
      path: "Media/photo.png",
      absolutePath: assetFile,
    });

    const response = await GET(
      new NextRequest("http://localhost/api/v1/files/asset?path=Media/photo.png"),
    );
    const body = await response.arrayBuffer();

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/png");
    expect(response.headers.get("Content-Length")).toBe("4");
    expect(body.byteLength).toBe(4);
  });

  it("keeps an SVG opened on its own address from running script", async () => {
    vi.mocked(readFileForViewer).mockResolvedValueOnce({
      root: "/",
      path: "Media/logo.svg",
      name: "logo.svg",
      ext: "svg",
      mode: "image",
      mimeType: "image/svg+xml",
      sizeBytes: 4,
      modifiedAt: "2026-02-26T12:00:00.000Z",
      mtimeMs: 5,
      content: null,
    });
    vi.mocked(resolveReadableFileAbsolutePath).mockResolvedValueOnce({ root: "/", path: "Media/logo.svg", absolutePath: assetFile });

    const response = await GET(new NextRequest("http://localhost/api/v1/files/asset?path=Media/logo.svg"));
    const policy = response.headers.get("Content-Security-Policy");
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("sandbox");
    expect(policy).not.toContain("allow-scripts");
  });

  it("has no general policy put over the ones these routes write", async () => {
    // Next keeps the value from next.config.mjs over the route's own.
    const { default: config } = await import("../../../../../../../next.config.mjs");
    const rules = await config.headers!();
    const policies = (path: string) =>
      rules
        .filter((rule) => new RegExp(`^${rule.source.replace(":path*", ".*")}$`).test(path))
        .flatMap((rule) => rule.headers.filter((header) => header.key === "Content-Security-Policy"));

    expect(policies("/api/v1/files/asset")).toEqual([]);
    expect(policies("/api/v1/store/assets/some-store/Apps/app/icon.svg")).toEqual([]);
    expect(policies("/api/public/share/token")).toEqual([]);
    for (const path of ["/", "/files", "/api/v1/files", "/api/v1/store/apps"]) expect(policies(path)).toHaveLength(1);
  });

  describe("with thumb", () => {
    async function getThumb(bytes: Buffer) {
      await writeFile(assetFile, bytes);
      vi.mocked(readFileForViewer).mockResolvedValueOnce({
        root: "/",
        path: "Media/photo.png",
        name: "photo.png",
        ext: "png",
        mode: "image",
        mimeType: "image/png",
        sizeBytes: bytes.length,
        modifiedAt: "2026-02-26T12:00:00.000Z",
        mtimeMs: 1,
        content: null,
      });
      vi.mocked(resolveReadableFileAbsolutePath).mockResolvedValueOnce({
        root: "/",
        path: "Media/photo.png",
        absolutePath: assetFile,
      });
      return GET(new NextRequest("http://localhost/api/v1/files/asset?path=Media/photo.png&thumb=1"));
    }

    it("sends a small picture the browser may keep", async () => {
      const big = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "red" } }).png().toBuffer();
      // More at once than are decoded at once: every one still gets its answer.
      const responses = [];
      for (let i = 0; i < 5; i += 1) responses.push(getThumb(big));
      for (const response of await Promise.all(responses)) {
        expect(response.headers.get("Content-Type")).toBe("image/webp");
        expect(response.headers.get("Cache-Control")).toContain("immutable");
        const meta = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
        expect([meta.width, meta.height]).toEqual([480, 240]);
      }
    });

    it("sends the picture itself, uncached, when it cannot be made small", async () => {
      const response = await getThumb(Buffer.from([1, 2, 3, 4]));
      expect(response.headers.get("Content-Type")).toBe("image/png");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect((await response.arrayBuffer()).byteLength).toBe(4);
    });
  });

  it("keeps an SVG opened on its own address from running script", async () => {
    vi.mocked(readFileForViewer).mockResolvedValueOnce({
      root: "/",
      path: "Media/logo.svg",
      name: "logo.svg",
      ext: "svg",
      mode: "image",
      mimeType: "image/svg+xml",
      sizeBytes: 4,
      modifiedAt: "2026-02-26T12:00:00.000Z",
      mtimeMs: 5,
      content: null,
    });
    vi.mocked(resolveReadableFileAbsolutePath).mockResolvedValueOnce({ root: "/", path: "Media/logo.svg", absolutePath: assetFile });

    const response = await GET(new NextRequest("http://localhost/api/v1/files/asset?path=Media/logo.svg"));
    const policy = response.headers.get("Content-Security-Policy");
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("sandbox");
    expect(policy).not.toContain("allow-scripts");
  });

  it("has no general policy put over the ones these routes write", async () => {
    // Next keeps the value from next.config.mjs over the route's own.
    const { default: config } = await import("../../../../../../../next.config.mjs");
    const rules = await config.headers!();
    const policies = (path: string) =>
      rules
        .filter((rule) => new RegExp(`^${rule.source.replace(":path*", ".*")}$`).test(path))
        .flatMap((rule) => rule.headers.filter((header) => header.key === "Content-Security-Policy"));

    expect(policies("/api/v1/files/asset")).toEqual([]);
    expect(policies("/api/v1/store/assets/some-store/Apps/app/icon.svg")).toEqual([]);
    expect(policies("/api/public/share/token")).toEqual([]);
    for (const path of ["/", "/files", "/api/v1/files", "/api/v1/store/apps"]) expect(policies(path)).toHaveLength(1);
  });

  it("maps service errors", async () => {
    vi.mocked(readFileForViewer).mockRejectedValueOnce(
      new FileServiceError("blocked", { code: "symlink_blocked", statusCode: 403 }),
    );

    const response = await GET(
      new NextRequest("http://localhost/api/v1/files/asset?path=bad"),
    );
    const json = (await response.json()) as { code: string };

    expect(response.status).toBe(403);
    expect(json.code).toBe("symlink_blocked");
  });
});
