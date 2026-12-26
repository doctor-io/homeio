import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type * as StoreCatalog from "@/lib/server/modules/store/catalog";
import type { StoreCatalogCategory } from "@/lib/shared/contracts/apps";

vi.mock("@/lib/server/modules/store/catalog", async (importOriginal) => ({
  ...(await importOriginal<typeof StoreCatalog>()),
  findStoreCatalogTemplateByAppId: vi.fn(),
  getStoreCatalogSnapshot: vi.fn(),
}));

vi.mock("@/lib/server/modules/store/custom-apps", () => ({
  findCustomStoreTemplateByAppId: vi.fn(),
  listCustomStoreTemplates: vi.fn(),
}));

vi.mock("@/lib/server/modules/apps/stacks-repository", () => ({
  findInstalledStackByAppId: vi.fn(),
  listInstalledStacksFromDb: vi.fn(),
  patchInstalledStackMeta: vi.fn(),
}));

vi.mock("@/lib/server/modules/apps/operations", () => ({
  startStoreOperation: vi.fn(),
  resolveStoreComposeSource: vi.fn(),
  StoreOperationError: class StoreOperationError extends Error {
    constructor(message: string, public code: string, public statusCode: number) {
      super(message);
    }
  },
}));

vi.mock("@/lib/server/modules/docker/stats", () => ({
  listContainers: vi.fn(async () => []),
}));

// /proc/net/tcp with nginx listening on 0.0.0.0:80 (0x0050).
const procNetTcp = vi.hoisted(() => ({ value: "" }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: vi.fn((file: unknown, ...rest: unknown[]) =>
      file === "/proc/net/tcp"
        ? Promise.resolve(procNetTcp.value)
        : (actual.readFile as (...a: unknown[]) => Promise<unknown>)(file, ...rest)),
  };
});

import {
  findStoreCatalogTemplateByAppId,
  getStoreCatalogSnapshot,
} from "@/lib/server/modules/store/catalog";
import {
  findCustomStoreTemplateByAppId,
  listCustomStoreTemplates,
} from "@/lib/server/modules/store/custom-apps";
import { resolveStoreComposeSource, startStoreOperation } from "@/lib/server/modules/apps/operations";
import { listContainers } from "@/lib/server/modules/docker/stats";
import { resolveStoreStacksRoot } from "@/lib/server/storage/data-root";
import {
  findInstalledStackByAppId,
  listInstalledStacksFromDb,
  patchInstalledStackMeta,
} from "@/lib/server/modules/apps/stacks-repository";
import {
  getStoreAppDetail,
  getStoreCatalogView,
  saveAppSettings,
  startAppLifecycleAction,
} from "@/lib/server/modules/store/service";

const networkCategory: StoreCatalogCategory = {
  id: "network",
  name: "Network",
  description: "Network apps",
  appCount: 1,
  appCountBySource: { "official-casaos": 1 },
};

function createCatalogApp(overrides: Partial<Awaited<ReturnType<typeof getStoreCatalogSnapshot>>["apps"][number]> = {}) {
  return {
    appId: "adguard-home",
    templateName: "adguard-home",
    name: "AdGuard Home",
    description: "DNS",
    platform: "Docker Compose",
    note: "note",
    categories: ["Network"],
    logoUrl: null,
    repositoryUrl: "https://github.com/IceWhaleTech/CasaOS-AppStore",
    stackFile: "Apps/AdGuardHome/docker-compose.yml",
    composePath: "/tmp/CasaOS-AppStore/Apps/AdGuardHome/docker-compose.yml",
    env: [],
    screenshots: [],
    image: "adguard/adguardhome:v1",
    volumes: [],
    port: 3001,
    scheme: "http",
    index: "/",
    mainServiceName: "adguard-home",
    sourceId: "official-casaos",
    sourceName: "Official CasaOS",
    sourceKind: "official" as const,
    ...overrides,
  };
}

function createInstalledStack(overrides: Partial<Awaited<ReturnType<typeof listInstalledStacksFromDb>>[number]> = {}) {
  return {
    appId: "adguard-home",
    templateName: "adguard-home",
    stackName: "adguard-home",
    composePath: "/tmp/compose.yml",
    status: "installed" as const,
    webUiPort: 3001,
    webUiUrl: null,
    tunnelSubdomain: null,
    env: {},
    displayName: null,
    iconUrl: null,
    installedAt: "2026-02-23T00:00:00.000Z",
    updatedAt: "2026-02-23T00:00:00.000Z",
    isUpToDate: true,
    lastUpdateCheck: null,
    localDigest: "sha256:aaa",
    remoteDigest: "sha256:aaa",
    ...overrides,
  };
}

describe("store service", () => {
  beforeEach(() => {
    vi.mocked(findStoreCatalogTemplateByAppId).mockReset();
    vi.mocked(getStoreCatalogSnapshot).mockReset();
    vi.mocked(findCustomStoreTemplateByAppId).mockReset();
    vi.mocked(listCustomStoreTemplates).mockReset();
    vi.mocked(findInstalledStackByAppId).mockReset();
    vi.mocked(listInstalledStacksFromDb).mockReset();
    vi.mocked(startStoreOperation).mockReset();
    vi.mocked(listCustomStoreTemplates).mockResolvedValue([]);
    vi.mocked(findCustomStoreTemplateByAppId).mockResolvedValue(null);
    vi.mocked(getStoreCatalogSnapshot).mockResolvedValue({
      apps: [createCatalogApp()],
      categories: [networkCategory],
      featuredAppIds: ["adguard-home"],
      recommendedAppIds: ["adguard-home"],
      sourcePath: "/DATA/AppStore/CasaOS-AppStore",
      sources: [
        {
          id: "official-casaos",
          name: "Official CasaOS",
          url: "https://github.com/IceWhaleTech/CasaOS-AppStore",
          kind: "official",
          enabled: true,
          status: "ready",
          sourcePath: "/DATA/AppStore/CasaOS-AppStore",
          suppressedAppIds: [],
          addedAt: "2026-02-23T00:00:00.000Z",
          updatedAt: "2026-02-23T00:00:00.000Z",
          lastSyncedAt: "2026-02-23T00:00:00.000Z",
          lastError: null,
        },
      ],
    });
  });

  it("merges catalog with installed stack state and exposes catalog meta", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "store-service-installed-image-"));
    const composePath = path.join(tempDir, "docker-compose.yml");
    await writeFile(
      composePath,
      "services:\n  adguard-home:\n    image: adguard/adguardhome:v0.107.0\n",
      "utf8",
    );
    vi.mocked(listInstalledStacksFromDb).mockResolvedValueOnce([
      createInstalledStack({ composePath }),
    ]);
    vi.mocked(getStoreCatalogSnapshot).mockResolvedValueOnce({
      apps: [
        createCatalogApp({
          description: "A".repeat(400),
        }),
      ],
      categories: [networkCategory],
      featuredAppIds: ["adguard-home"],
      recommendedAppIds: ["adguard-home"],
      sourcePath: "/DATA/AppStore/CasaOS-AppStore",
      sources: [],
    });

    const result = await getStoreCatalogView({ installedOnly: true });

    expect(result.apps).toEqual([
      expect.objectContaining({
        id: "adguard-home",
        status: "installed",
        webUiPort: 3001,
        updateAvailable: true,
        installedImage: "adguard/adguardhome:v0.107.0",
        description: `${"A".repeat(219)}…`,
      }),
    ]);
    expect(result.categories[0]?.name).toBe("Network");
    expect(result.featuredAppIds).toContain("adguard-home");
    await rm(tempDir, { recursive: true, force: true });
  });

  it("matches normalized catalog categories and merges the Custom category", async () => {
    vi.mocked(getStoreCatalogSnapshot).mockResolvedValue({
      apps: [createCatalogApp({ categories: ["Network  Tools", "custom"] })],
      categories: [
        { ...networkCategory, id: "network-tools", name: "Network Tools", description: "Tools" },
        { ...networkCategory, id: "custom", name: "Custom", description: "Community apps" },
      ],
      featuredAppIds: [],
      recommendedAppIds: [],
      sourcePath: "/DATA/AppStore/CasaOS-AppStore",
      sources: [],
    });
    vi.mocked(listInstalledStacksFromDb).mockResolvedValue([]);
    vi.mocked(listCustomStoreTemplates).mockResolvedValue([{
      ...createCatalogApp({ appId: "local-app", name: "Local App", categories: ["Media", "Network Tools", "custom"] }),
      isCustom: true,
      sourceType: "docker-compose",
      composeContent: "",
      sourceText: "",
    }]);

    const view = await getStoreCatalogView({ category: "Network Tools", search: "AdGuard" });
    expect(view.apps.map((app) => app.id)).toEqual(["adguard-home"]);
    expect(view.categories.map(({ id, appCount, appCountBySource }) => [id, appCount, appCountBySource])).toEqual([
      ["network-tools", 2, { "official-casaos": 1, custom: 1 }],
      ["custom", 2, { "official-casaos": 1, custom: 1 }],
      ["media", 1, { custom: 1 }],
    ]);
    expect((await getStoreCatalogView({ category: "Custom" })).apps.map((app) => app.id))
      .toEqual(["adguard-home", "local-app"]);
  });

  it("returns detail or null", async () => {
    vi.mocked(findStoreCatalogTemplateByAppId).mockResolvedValueOnce(createCatalogApp({ appId: "homepage", templateName: "homepage", name: "Homepage" }));
    vi.mocked(findInstalledStackByAppId).mockResolvedValueOnce(null);

    const detail = await getStoreAppDetail("homepage");
    expect(detail?.id).toBe("homepage");
    expect(detail?.description).toBe("DNS");
    expect(detail?.screenshots).toEqual([]);

    vi.mocked(findStoreCatalogTemplateByAppId).mockResolvedValueOnce(null);
    const missing = await getStoreAppDetail("missing");
    expect(missing).toBeNull();
  });

  it("refuses to move an app onto the server's network on a port the server already uses", async () => {
    procNetTcp.value = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 00000000:0050 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1 1",
    ].join("\n");
    vi.mocked(findInstalledStackByAppId).mockResolvedValue(null);
    const compose = "services:\n  vaultwarden:\n    image: vaultwarden/server\n    network_mode: host\n";

    await expect(
      saveAppSettings({ appId: "vaultwarden", displayName: "Vault", composeSource: compose, webUiPort: 80 }),
    ).rejects.toThrow("Port 80 is already in use on this server");
    expect(patchInstalledStackMeta).not.toHaveBeenCalled();
    expect(startStoreOperation).not.toHaveBeenCalled();

    vi.mocked(startStoreOperation).mockResolvedValueOnce({ operationId: "op" });
    await saveAppSettings({ appId: "vaultwarden", composeSource: compose, webUiPort: 8080 });
    expect(startStoreOperation).toHaveBeenCalled();
  });

  it("refuses a fresh install on a taken or reserved port before queuing it", async () => {
    procNetTcp.value = [
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1 1",
      "   1: 0100007F:1538 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1 1",
    ].join("\n");
    vi.mocked(findInstalledStackByAppId).mockResolvedValue(null);
    vi.mocked(listInstalledStacksFromDb).mockResolvedValue([]);
    const publish = (port: string) => `services:\n  whoami:\n    image: traefik/whoami\n    ports:\n      - "${port}:80"\n`;

    await expect(startAppLifecycleAction({ appId: "whoami", action: "install", composeSource: publish("80") }))
      .rejects.toThrow("Port 80 is below 1024");
    // SSH listens on 22 (0x0016): with host network the port check is the server's own.
    await expect(startAppLifecycleAction({
      appId: "whoami", action: "install", webUiPort: 22,
      composeSource: "services:\n  whoami:\n    image: traefik/whoami\n    network_mode: host\n",
    })).rejects.toThrow("Port 22 is already in use on this server");
    // Postgres on 127.0.0.1:5432 (0x1538) still blocks a container publishing 5432.
    await expect(startAppLifecycleAction({ appId: "whoami", action: "install", composeSource: publish("5432") }))
      .rejects.toThrow("Port 5432 is already in use on this server");
    await expect(startAppLifecycleAction({ appId: "whoami", action: "install", composeSource: publish("8090") }))
      .resolves.toBeUndefined();
    expect(startStoreOperation).toHaveBeenCalledTimes(1);
  });

  describe("Install without changing the settings", () => {
    const adguard = [
      "services:",
      "  adguard-home:",
      "    image: adguard/adguardhome:v1.0.3",
      "    container_name: adguard-home",
      "    ports:",
      "      - target: 3000",
      '        published: "8111"',
      "      - target: 53",
      '        published: "53"',
    ].join("\n");
    const listening = (...hexPorts: string[]) =>
      ["  sl  local_address rem_address   st", ...hexPorts.map((port, i) => `   ${i}: 3500007F:${port} 00000000:0000 0A 0 0 0`)].join("\n");

    beforeEach(() => {
      vi.mocked(findStoreCatalogTemplateByAppId).mockResolvedValue(createCatalogApp({ appId: "adguard-home", port: 8111 }));
      vi.mocked(resolveStoreComposeSource).mockResolvedValue(adguard);
      vi.mocked(findInstalledStackByAppId).mockResolvedValue(null);
      vi.mocked(listInstalledStacksFromDb).mockResolvedValue([]);
      vi.mocked(listContainers).mockResolvedValue([]);
    });

    it("refuses before the download when the app's port is taken", async () => {
      // systemd-resolved on 127.0.0.53:53 (0x0035), as on Ubuntu.
      procNetTcp.value = listening("0035");
      await expect(startAppLifecycleAction({ appId: "adguard-home", action: "install" })).rejects.toThrow("Port 53 is already in use on this server");
      expect(startStoreOperation).not.toHaveBeenCalled();
    });

    it("goes on when the ports are free, a low port next to the page's own included", async () => {
      procNetTcp.value = listening("0016");
      await startAppLifecycleAction({ appId: "adguard-home", action: "install" });
      expect(startStoreOperation).toHaveBeenCalledTimes(1);
    });

    it("checks the port that was asked for, not the store's", async () => {
      procNetTcp.value = listening("1FAF"); // 8111
      await expect(startAppLifecycleAction({ appId: "adguard-home", action: "install" })).rejects.toThrow("Port 8111");
      await startAppLifecycleAction({ appId: "adguard-home", action: "install", webUiPort: 8222 });
      expect(startStoreOperation).toHaveBeenCalledTimes(1);
    });

    it("lets a new try take over what a failed one left, but not another stack's containers", async () => {
      const left = (file: string) => ({
        Id: "abc", Names: ["/adguard-home"], Ports: [{ PublicPort: 53 }],
        Labels: { "com.docker.compose.project": "adguard-home", "com.docker.compose.project.config_files": file },
      });
      procNetTcp.value = listening("0035");
      vi.mocked(listContainers).mockResolvedValue([left(path.join(resolveStoreStacksRoot(), "adguard-home", "docker-compose.yml"))] as never);
      await startAppLifecycleAction({ appId: "adguard-home", action: "install" });
      expect(startStoreOperation).toHaveBeenCalledTimes(1);

      vi.mocked(listContainers).mockResolvedValue([left("/home/me/adguard/docker-compose.yml")] as never);
      await expect(startAppLifecycleAction({ appId: "adguard-home", action: "install" })).rejects.toThrow('already published by "adguard-home"');
    });
  });

  it("proxies lifecycle action start", async () => {
    vi.mocked(startStoreOperation).mockResolvedValueOnce({
      operationId: "11111111-1111-1111-1111-111111111111",
    });

    const result = await startAppLifecycleAction({
      appId: "homepage",
      action: "redeploy",
      webUiPort: 3100,
    });

    expect(result).toEqual({
      operationId: "11111111-1111-1111-1111-111111111111",
    });
    expect(startStoreOperation).toHaveBeenCalledWith({
      appId: "homepage",
      action: "redeploy",
      displayName: undefined,
      env: undefined,
      webUiPort: 3100,
      composeSource: undefined,
      removeVolumes: undefined,
      resetToCatalog: undefined,
    });
  });
});
