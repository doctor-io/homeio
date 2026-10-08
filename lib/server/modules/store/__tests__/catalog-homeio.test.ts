import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/modules/store/catalog-config", () => ({
  OFFICIAL_STORE_SOURCE_ID: "official-homeio",
  mutateStoreCatalogSources: vi.fn(),
  readStoreCatalogConfig: vi.fn(),
  readStoreCatalogSources: vi.fn(),
  resolveStoreCatalogsRoot: vi.fn(() => "/tmp"),
  writeStoreCatalogConfig: vi.fn(),
}));

vi.mock("@/lib/server/storage/data-root", () => ({
  ensureDataRootDirectories: vi.fn(),
}));

import {
  mutateStoreCatalogSources,
  readStoreCatalogSources,
  resolveStoreCatalogsRoot,
} from "@/lib/server/modules/store/catalog-config";
import type { StoreCatalogSource } from "@/lib/shared/contracts/apps";

function source(id: string, sourcePath: string, enabled = true): StoreCatalogSource {
  const now = new Date().toISOString();
  return {
    id,
    name: id,
    url: `https://example.com/${id}.zip`,
    kind: "remote",
    enabled,
    status: "ready",
    sourcePath,
    suppressedAppIds: [],
    addedAt: now,
    updatedAt: now,
    lastSyncedAt: now,
    lastError: null,
  };
}

describe("store catalog, Homeio format", () => {
  let homeioRoot = "";
  let casaosRoot = "";

  beforeEach(async () => {
    vi.resetModules();
    homeioRoot = await mkdtemp(path.join(os.tmpdir(), "homeio-format-"));
    casaosRoot = await mkdtemp(path.join(os.tmpdir(), "casaos-format-"));

    const app = path.join(homeioRoot, "Apps", "demo");
    await mkdir(path.join(app, "screenshots"), { recursive: true });
    await writeFile(
      path.join(homeioRoot, "store.yml"),
      `format: 1
categories:
  - { id: ai, name: { en: AI } }
featured: [demo]
`,
    );
    await writeFile(
      path.join(app, "homeio.yml"),
      `id: demo
name: Demo
tagline: { en: Short line }
description: { en: Long text }
category: ai
main: web
port: 8080
`,
    );
    await writeFile(
      path.join(app, "docker-compose.yml"),
      `name: demo
services:
  web:
    image: example/demo:1.0.0
    ports: ["3050:8080"]
`,
    );
    await writeFile(path.join(app, "icon.svg"), "<svg/>");
    await writeFile(path.join(app, "screenshots", "1.webp"), "webp");

    await mkdir(path.join(casaosRoot, "Apps", "Old"), { recursive: true });
    await writeFile(
      path.join(casaosRoot, "Apps", "Old", "docker-compose.yml"),
      `name: old
services:
  old:
    image: example/old:1
    ports: ["3001:80"]
x-casaos:
  main: old
  category: Network
  title: { en_us: Old }
  tagline: { en_us: From CasaOS }
`,
    );

    vi.mocked(readStoreCatalogSources).mockResolvedValue([
      source("homeio", homeioRoot),
      source("casaos", casaosRoot),
    ]);
  });

  afterEach(async () => {
    vi.clearAllMocks();
    await rm(homeioRoot, { recursive: true, force: true });
    await rm(casaosRoot, { recursive: true, force: true });
  });

  it("reads a Homeio store next to a CasaOS one", async () => {
    const { getStoreCatalogSnapshot } = await import("@/lib/server/modules/store/catalog");
    const snapshot = await getStoreCatalogSnapshot({ bypassCache: true });

    const demo = snapshot.apps.find((app) => app.appId === "demo");
    expect(demo).toMatchObject({
      name: "Demo",
      tagline: "Short line",
      categories: ["AI"],
      port: 3050,
      stackFile: "Apps/demo/docker-compose.yml",
      logoUrl: "/api/v1/store/assets/homeio/Apps/demo/icon.svg",
      screenshots: ["/api/v1/store/assets/homeio/Apps/demo/screenshots/1.webp"],
      sourceId: "homeio",
    });
    expect(snapshot.apps.find((app) => app.appId === "old")).toMatchObject({
      tagline: "From CasaOS",
      sourceId: "casaos",
    });
  });

  it("picks up a new screenshot once the revalidation interval has passed", async () => {
    // Only the clock is faked, so the 30 s revalidation interval can elapse
    // while the files keep their real timestamps.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { getStoreCatalogSnapshot } = await import("@/lib/server/modules/store/catalog");
      const first = await getStoreCatalogSnapshot();
      expect(first.apps.find((app) => app.appId === "demo")?.screenshots).toHaveLength(1);

      await writeFile(path.join(homeioRoot, "Apps", "demo", "screenshots", "2.webp"), "webp");
      vi.setSystemTime(Date.now() + 31_000);
      const second = await getStoreCatalogSnapshot();

      expect(second.apps.find((app) => app.appId === "demo")?.screenshots).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("only advertises the featured apps of the official source", async () => {
    // The official source is the one marked "official"; these are both remote.
    const { getStoreCatalogSnapshot } = await import("@/lib/server/modules/store/catalog");
    const snapshot = await getStoreCatalogSnapshot({ bypassCache: true });

    expect(snapshot.featuredAppIds).toEqual([]);
  });

  it("removing a source also removes its checkout, and nothing else", async () => {
    const sources = [source("homeio", homeioRoot), source("casaos", casaosRoot)];
    vi.mocked(readStoreCatalogSources).mockResolvedValue(sources);
    vi.mocked(resolveStoreCatalogsRoot).mockReturnValue(path.dirname(casaosRoot));
    vi.mocked(mutateStoreCatalogSources).mockImplementation(async (mutator) =>
      mutator(sources).result,
    );
    const { removeStoreCatalogSource } = await import("@/lib/server/modules/store/catalog");

    await removeStoreCatalogSource("casaos");

    expect(existsSync(casaosRoot)).toBe(false);
    expect(existsSync(homeioRoot)).toBe(true);
  });

  describe("readStoreAsset", () => {
    it("serves an icon and a screenshot with their type", async () => {
      const { readStoreAsset } = await import("@/lib/server/modules/store/catalog");

      const icon = await readStoreAsset("homeio", "Apps/demo/icon.svg");
      expect(icon?.contentType).toBe("image/svg+xml");
      expect(icon?.bytes.toString()).toBe("<svg/>");

      const shot = await readStoreAsset("homeio", "Apps/demo/screenshots/1.webp");
      expect(shot?.contentType).toBe("image/webp");
    });

    it("refuses anything outside the icon and screenshot layout", async () => {
      const { readStoreAsset } = await import("@/lib/server/modules/store/catalog");

      for (const bad of [
        "Apps/demo/docker-compose.yml",
        "Apps/demo/homeio.yml",
        "store.yml",
        "Apps/../store.yml",
        "Apps/demo/screenshots/../../homeio.yml",
        "Apps/demo/icon.svg/../../../etc/passwd",
      ]) {
        expect(await readStoreAsset("homeio", bad)).toBeNull();
      }
    });

    it("refuses an unknown or disabled source", async () => {
      vi.mocked(readStoreCatalogSources).mockResolvedValue([
        source("homeio", homeioRoot, false),
      ]);
      const { readStoreAsset } = await import("@/lib/server/modules/store/catalog");

      expect(await readStoreAsset("homeio", "Apps/demo/icon.svg")).toBeNull();
      expect(await readStoreAsset("nope", "Apps/demo/icon.svg")).toBeNull();
    });

    it("does not follow a symlink out of the source", async () => {
      const secret = path.join(casaosRoot, "secret.webp");
      await writeFile(secret, "secret");
      await symlink(secret, path.join(homeioRoot, "Apps", "demo", "screenshots", "leak.webp"));
      const { readStoreAsset } = await import("@/lib/server/modules/store/catalog");

      expect(await readStoreAsset("homeio", "Apps/demo/screenshots/leak.webp")).toBeNull();
    });
  });
});
