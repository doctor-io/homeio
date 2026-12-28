/* @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppOperationState } from "@/modules/apps/hooks/useStoreActions";
import type { InstalledStackConfig, StoreAppDetail, StoreAppSummary, StoreCatalogSource } from "@/lib/shared/contracts/apps";
import { queryKeys } from "@/lib/shared/query-keys";
import { createTestQueryClient, createWrapper } from "@/test/query-client-wrapper";

const useStoreCatalogMock = vi.fn();
const useStoreAppMock = vi.fn();
const useStoreActionsMock = vi.fn();
const useInstalledAppsMock = vi.fn();
const useStoreOperationMock = vi.fn();
const useAppComposeMock = vi.fn();
const useStoreSourcesMock = vi.fn();
const useStoreSourceActionsMock = vi.fn();

vi.mock("@/modules/apps/hooks/useStoreCatalog", () => ({
  useStoreCatalog: (...args: unknown[]) => useStoreCatalogMock(...args),
}));

vi.mock("@/modules/apps/hooks/useStoreApp", () => ({
  useStoreApp: (...args: unknown[]) => useStoreAppMock(...args),
}));

vi.mock("@/modules/apps/hooks/useStoreActions", () => ({
  useStoreActions: (...args: unknown[]) => useStoreActionsMock(...args),
}));

vi.mock("@/modules/apps/hooks/useInstalledApps", () => ({
  useInstalledApps: (...args: unknown[]) => useInstalledAppsMock(...args),
}));

vi.mock("@/modules/apps/hooks/useStoreOperation", () => ({
  useStoreOperation: (...args: unknown[]) => useStoreOperationMock(...args),
}));

vi.mock("@/modules/apps/hooks/useAppCompose", () => ({
  useAppCompose: (...args: unknown[]) => useAppComposeMock(...args),
}));

vi.mock("@/modules/apps/hooks/useStoreSources", () => ({
  useStoreSources: (...args: unknown[]) => useStoreSourcesMock(...args),
  useStoreSourceActions: (...args: unknown[]) => useStoreSourceActionsMock(...args),
}));

import { AppStore } from "@/modules/apps/components/app-store";

const summaryApp: StoreAppSummary = {
  id: "plex",
  name: "Plex",
  description: "Media server",
  platform: "Docker",
  categories: ["Media"],
  logoUrl: "https://cdn.example.com/plex.png",
  heroImageUrl: "https://cdn.example.com/plex-hero.png",
  repositoryUrl: "https://github.com/plex",
  stackFile: "Apps/Plex/docker-compose.yml",
  status: "not_installed",
  webUiPort: null,
  updateAvailable: false,
  sourceId: "official-casaos",
  sourceName: "Official CasaOS",
  sourceKind: "official",
};

const installedSummaryApp: StoreAppSummary = {
  ...summaryApp,
  status: "installed",
  webUiPort: 32400,
};

const updatableSummaryApp: StoreAppSummary = {
  ...installedSummaryApp,
  updateAvailable: true,
  installedImage: "plexinc/pms-docker:1.41.2",
  image: "plexinc/pms-docker:1.41.3",
};

const installedConfig: InstalledStackConfig = {
  appId: "plex",
  templateName: "plex",
  stackName: "plex-stack",
  composePath: "/tmp/stacks/plex/docker-compose.yml",
  status: "installed",
  webUiPort: 32400,
  webUiUrl: null,
  tunnelSubdomain: null,
  env: {
    TZ: "UTC",
  },
  displayName: null,
  iconUrl: null,
  installedAt: "2026-02-23T10:00:00.000Z",
  updatedAt: "2026-02-23T10:00:00.000Z",
  isUpToDate: true,
  lastUpdateCheck: null,
};

const appDetail: StoreAppDetail = {
  ...installedSummaryApp,
  note: "Install Plex from CasaOS.",
  env: [
    {
      name: "TZ",
      label: "Timezone",
      default: "UTC",
      description: "Timezone used by the container",
    },
  ],
  screenshots: ["https://cdn.example.com/plex-shot.png"],
  installedConfig,
};

const updatableAppDetail: StoreAppDetail = {
  ...appDetail,
  ...updatableSummaryApp,
};

const installableAppDetail: StoreAppDetail = {
  ...appDetail,
  ...summaryApp,
  note: "Install Plex from CasaOS.",
};

function setup({
  apps = [summaryApp],
  detail = null,
  operationsByApp = {},
  categories = [{ id: "media", name: "Media", description: "Media apps", appCount: apps.length }],
  featuredAppIds = [apps[0]?.id].filter(Boolean) as string[],
  recommendedAppIds = [apps[0]?.id].filter(Boolean) as string[],
  sources = [],
  installed,
}: {
  apps?: StoreAppSummary[];
  detail?: StoreAppDetail | null;
  operationsByApp?: Record<string, AppOperationState>;
  categories?: Array<{ id: string; name: string; description: string; appCount: number }>;
  featuredAppIds?: string[];
  recommendedAppIds?: string[];
  sources?: StoreCatalogSource[];
  installed?: unknown[];
} = {}) {
  const client = createTestQueryClient();
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");
  const installApp = vi.fn().mockResolvedValue(undefined);
  const installCustomApp = vi.fn().mockResolvedValue(undefined);
  const updateApp = vi.fn().mockResolvedValue(undefined);
  const redeployApp = vi.fn().mockResolvedValue(undefined);
  const uninstallApp = vi.fn().mockResolvedValue(undefined);
  const startApp = vi.fn().mockResolvedValue(undefined);

  useStoreCatalogMock.mockReturnValue({
    data: {
      apps,
      categories,
      featuredAppIds,
      recommendedAppIds,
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
          addedAt: "2026-02-23T10:00:00.000Z",
          updatedAt: "2026-02-23T10:00:00.000Z",
          lastSyncedAt: "2026-02-23T10:00:00.000Z",
          lastError: null,
        },
      ],
    },
    isLoading: false,
    isError: false,
  });
  useStoreAppMock.mockReturnValue({
    data: detail,
    isLoading: false,
  });
  useStoreActionsMock.mockReturnValue({
    operationsByApp,
    installApp,
    installCustomApp,
    updateApp,
    redeployApp,
    uninstallApp,
    startApp,
  });
  useStoreOperationMock.mockReturnValue({
    operation: null,
    latestEvent: null,
    isLoading: false,
    isError: false,
    error: null,
  });
  useInstalledAppsMock.mockReturnValue({
    data: installed ?? apps.filter((app) => app.status !== "not_installed").map((app) => ({
      id: app.id,
      name: app.name,
      stackName: `${app.id}-stack`,
      composePath: `/tmp/stacks/${app.id}/docker-compose.yml`,
      webUiPort: app.webUiPort ?? null,
      containerName: app.id,
      status: "running",
      activeOperation: null,
      updatedAt: "2026-02-23T10:00:00.000Z",
    })),
    isLoading: false,
    isError: false,
  });
  useAppComposeMock.mockReturnValue({
    data: null,
    isLoading: false,
    isError: false,
    error: null,
  });
  useStoreSourcesMock.mockReturnValue({
    data: sources,
    isLoading: false,
    isError: false,
    error: null,
  });
  const sourceMutation = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), reset: vi.fn(), isPending: false, error: null, variables: undefined });
  const sourceActions = {
    addSource: sourceMutation(),
    updateSource: sourceMutation(),
    refreshSource: sourceMutation(),
    removeSource: sourceMutation(),
  };
  useStoreSourceActionsMock.mockReturnValue(sourceActions);

  render(<AppStore />, {
    wrapper: createWrapper(client),
  });

  return {
    client,
    invalidateSpy,
    sourceActions,
    installApp,
    installCustomApp,
    updateApp,
    redeployApp,
    uninstallApp,
    startApp,
  };
}

describe("AppStore", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({}),
      }),
    );
    useStoreCatalogMock.mockReset();
    useStoreAppMock.mockReset();
    useStoreActionsMock.mockReset();
    useInstalledAppsMock.mockReset();
    useStoreOperationMock.mockReset();
    useAppComposeMock.mockReset();
    useStoreSourcesMock.mockReset();
    useStoreSourceActionsMock.mockReset();
  });

  it("refreshes update availability when the store opens", async () => {
    const fetchMock = vi.mocked(fetch);
    const { invalidateSpy } = setup();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/v1/store/check-updates", {
        method: "POST",
        cache: "no-store",
      });
    });

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.storeCatalog });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: queryKeys.installedApps });
    });
  });

  it("opens on Discover, its places as tabs and its categories as chips", () => {
    setup();

    const nav = screen.getByRole("navigation", { name: "App Store sections" });
    expect(
      within(nav)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Discover", "Installed", "Updates", "Sources"]);
    expect(within(nav).getByRole("button", { name: "Discover" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByPlaceholderText("Search 1 apps")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Custom app" })).toBeTruthy();
    const chips = screen.getByRole("group", { name: "Categories" });
    expect(within(chips).getAllByRole("button").map((button) => button.textContent)).toEqual(["All apps", "Media"]);
  });

  it("features apps in large banners with Get and See the app", () => {
    const { installApp } = setup({ detail: installableAppDetail });

    const featured = within(screen.getByRole("region", { name: "Featured" })).getByRole("article", { name: "Plex" });
    expect(within(featured).getByRole("img", { name: "Plex screenshot" })).toBeTruthy();
    expect(within(featured).getByRole("button", { name: "See the app" })).toBeTruthy();
    fireEvent.click(within(featured).getByRole("button", { name: "Get" }));

    expect(installApp).toHaveBeenCalledWith({ appId: "plex" });
    // Installing shows the app page, where the steps appear.
    expect(screen.getByRole("heading", { level: 1, name: "Plex" })).toBeTruthy();
  });

  it("leads the banners with apps not installed yet, then shows popular apps and a list with Get and Open", () => {
    const apps = [
      { ...installedSummaryApp, id: "navidrome", name: "Navidrome" },
      summaryApp,
      { ...summaryApp, id: "jellyfin", name: "Jellyfin" },
      { ...summaryApp, id: "gitea", name: "Gitea" },
      { ...installedSummaryApp, id: "kuma", name: "Uptime Kuma" },
      { ...installedSummaryApp, id: "syncthing", name: "Syncthing" },
      { ...summaryApp, id: "ghost", name: "Ghost" },
    ];
    setup({ apps, featuredAppIds: ["navidrome", "plex", "jellyfin"], recommendedAppIds: ["gitea", "kuma"] });

    const banners = within(screen.getByRole("region", { name: "Featured" }))
      .getAllByRole("article")
      .map((article) => article.getAttribute("aria-label"));
    expect(banners).toHaveLength(3);
    expect(banners.at(-1)).toBe("Navidrome");
    const popular = screen.getByRole("group", { name: "Popular apps" });
    expect(within(popular).getAllByRole("button")).toHaveLength(5);
    const list = screen.getByRole("region", { name: "Recommended" });
    expect(within(list).getByRole("button", { name: "Get" })).toBeTruthy();
    expect(within(list).getByRole("link", { name: "Open" }).getAttribute("href")).toMatch(/:32400$/);
  });

  it("keeps a card to logo, name, one line and its action", () => {
    setup({ apps: [installedSummaryApp], featuredAppIds: [] });
    fireEvent.click(screen.getByRole("button", { name: "Installed1" }));

    const list = screen.getByRole("group", { name: "Installed" });
    const card = within(list).getByRole("button", { name: /view details for plex/i });
    expect(within(card).getByText("Plex")).toBeTruthy();
    expect(within(card).getByText("Media server")).toBeTruthy();
    expect(within(card).queryByText("Official CasaOS")).toBeNull();
    expect(within(card).queryByText(/32400/)).toBeNull();
  });

  it("filters by category from the chips", () => {
    const apps = [summaryApp, { ...summaryApp, id: "gitea", name: "Gitea", categories: ["Developer"] }];
    setup({
      apps,
      categories: [
        { id: "media", name: "Media", description: "", appCount: 1 },
        { id: "developer", name: "Developer", description: "", appCount: 1 },
      ],
    });

    fireEvent.click(screen.getByRole("button", { name: "Developer" }));

    expect(screen.getByRole("heading", { level: 1, name: "Developer" })).toBeTruthy();
    const list = screen.getByRole("group", { name: "Developer" });
    expect(within(list).getByText("Gitea")).toBeTruthy();
    expect(within(list).queryByText("Plex")).toBeNull();
  });

  it("searches the whole catalog from the title bar field", () => {
    setup({ apps: [summaryApp, { ...summaryApp, id: "gitea", name: "Gitea", description: "Git hosting" }] });

    fireEvent.change(screen.getByLabelText("Search apps"), { target: { value: "git" } });

    expect(screen.getByRole("heading", { level: 1, name: "Results for “git”" })).toBeTruthy();
    const results = screen.getByRole("group", { name: "Search results" });
    expect(within(results).getByText("Gitea")).toBeTruthy();
    expect(within(results).queryByText("Plex")).toBeNull();
  });

  it("keeps every section in sight in a narrow window, the search a button until it is wanted", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(388);
    vi.stubGlobal("ResizeObserver", class {
      constructor(private readonly resized: () => void) {}
      observe() { this.resized(); }
      disconnect() {}
    });
    setup({ apps: [summaryApp] });

    const nav = screen.getByRole("navigation", { name: "App Store sections" });
    expect(within(nav).getAllByRole("button").map((tab) => tab.textContent?.replace(/\d+/, ""))).toEqual(["Discover", "Installed", "Updates", "Sources"]);
    expect(screen.queryByRole("searchbox")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Search apps" }));
    const field = screen.getByRole("searchbox", { name: "Search apps" });
    expect(document.activeElement).toBe(field);
    expect(field.closest("[data-covers-title]")).toBeTruthy();
    fireEvent.change(field, { target: { value: "plex" } });
    expect(screen.getByRole("heading", { name: "Results for “plex”" })).toBeTruthy();
    // Emptied by hand it stays open, to type something else.
    fireEvent.change(field, { target: { value: "" } });
    expect(screen.getByRole("searchbox")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Close the search" }));
    expect(screen.queryByRole("searchbox")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Search apps" })));

    // An app's page has the title back, even when it was found by a search.
    fireEvent.click(screen.getByRole("button", { name: "Search apps" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "plex" } });
    fireEvent.click(screen.getByRole("button", { name: "View details for Plex" }));
    expect(document.querySelector("[data-covers-title]")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "App Store sections" })).toBeNull();
  });

  it("shows only apps with an update under Updates", () => {
    const { updateApp } = setup({
      apps: [updatableSummaryApp, { ...summaryApp, id: "gitea", name: "Gitea" }],
      featuredAppIds: [],
    });

    fireEvent.click(screen.getByRole("button", { name: "Updates1" }));
    const list = screen.getByRole("group", { name: "Updates" });
    expect(within(list).queryByText("Gitea")).toBeNull();
    fireEvent.click(within(list).getByRole("button", { name: "Update" }));

    expect(updateApp).toHaveBeenCalledWith({ appId: "plex" });
  });

  it("lists an installed app its sources no longer have, and opens its page", () => {
    setup({
      apps: [summaryApp],
      installed: [{ id: "bentopdf", name: "bentopdf", stackName: "bentopdf", composePath: "/x", webUiPort: 8080, status: "running", activeOperation: null, updatedAt: "2026-02-23T10:00:00.000Z" }],
    });
    fireEvent.click(screen.getByRole("button", { name: "Installed1" }));

    const list = screen.getByRole("group", { name: "Installed" });
    fireEvent.click(within(list).getByRole("button", { name: /view details for bentopdf/i }));
    expect(screen.getByRole("heading", { level: 1, name: "bentopdf" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Uninstall" })).toBeTruthy();
  });

  it("counts installed apps from the installed apps query", () => {
    setup({ apps: [installedSummaryApp, { ...installedSummaryApp, id: "jellyfin", name: "Jellyfin" }] });

    expect(screen.getByRole("button", { name: "Installed2" })).toBeTruthy();
  });

  it("opens an app page with its facts, and comes back", () => {
    setup({ detail: installableAppDetail, featuredAppIds: [] });
    fireEvent.click(screen.getByRole("button", { name: "Media" }));
    fireEvent.click(screen.getByRole("button", { name: /view details for plex/i }));

    expect(screen.getByRole("heading", { level: 1, name: "Plex" })).toBeTruthy();
    expect(screen.getByText("Media · from the Official CasaOS catalogue")).toBeTruthy();
    expect(screen.getByText("Install Plex from CasaOS.")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Plex screenshot 1" })).toBeTruthy();
    expect(screen.getByText("Official CasaOS")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Back to Media" }));
    expect(screen.getByRole("heading", { level: 1, name: "Media" })).toBeTruthy();
  });

  it("shows the install steps while an app installs", () => {
    setup({
      detail: installableAppDetail,
      operationsByApp: {
        plex: {
          operationId: "op-1",
          appId: "plex",
          action: "install",
          status: "running",
          progressPercent: 47,
          step: "pull-images",
          message: null,
        },
      },
    });

    const popularOrFeatured = within(screen.getByRole("region", { name: "Featured" })).getByRole("article", { name: "Plex" });
    fireEvent.click(within(popularOrFeatured).getByRole("button", { name: "47%" }));

    const installing = screen.getByRole("region", { name: "Installing Plex" });
    expect(within(installing).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("47");
    const steps = within(installing).getAllByRole("listitem").map((item) => item.textContent);
    expect(steps[0]).toContain("Prepared the settings");
    expect(steps[1]).toContain("Downloading images");
    expect(steps[1]).toContain("49% downloaded");
    expect(steps[3]).toContain("Starting Plex");

    fireEvent.click(within(installing).getByRole("button", { name: "Keep going in the background" }));
    expect(screen.getByRole("region", { name: "Featured" })).toBeTruthy();
  });

  it("says why an install failed and offers to try again", () => {
    const { installApp } = setup({
      detail: installableAppDetail,
      operationsByApp: {
        plex: {
          operationId: "op-1",
          appId: "plex",
          action: "install",
          status: "error",
          progressPercent: 15,
          step: "failed",
          message: "Port 32400 is taken",
        },
      },
    });

    fireEvent.click(within(within(screen.getByRole("region", { name: "Featured" })).getByRole("article", { name: "Plex" })).getByRole("button", { name: "Failed" }));
    const alert = screen.getByRole("alert");
    expect(within(alert).getByRole("heading", { name: "Plex didn’t start" })).toBeTruthy();
    expect(within(alert).getAllByText("Port 32400 is taken").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(installApp).toHaveBeenCalledWith({ appId: "plex" });
  });

  it("offers the next free port when Docker says the port is taken", () => {
    const { installApp } = setup({
      detail: installableAppDetail,
      operationsByApp: {
        plex: {
          operationId: "op-1",
          appId: "plex",
          action: "install",
          status: "error",
          progressPercent: 60,
          step: "failed",
          failedStep: "compose-up",
          message: "Bind for 0.0.0.0:32400 failed: port is already allocated",
        },
      },
    });

    fireEvent.click(within(within(screen.getByRole("region", { name: "Featured" })).getByRole("article", { name: "Plex" })).getByRole("button", { name: "Failed" }));
    expect(screen.getByText("Starting the containers")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use 32401 and retry" }));

    expect(installApp).toHaveBeenCalledWith({ appId: "plex", webUiPort: 32401 });
  });

  it("offers Start, not Open, for an app that is stopped, on its card and on its page", () => {
    const { startApp } = setup({
      apps: [installedSummaryApp],
      detail: appDetail,
      featuredAppIds: [],
      installed: [{ id: "plex", name: "Plex", stackName: "plex", webUiPort: 32400, containerName: "plex", status: "stopped", activeOperation: null }],
    });
    fireEvent.click(screen.getByRole("button", { name: "Installed1" }));
    expect(screen.queryByRole("link", { name: "Open" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(startApp).toHaveBeenCalledWith("plex");

    fireEvent.click(screen.getByRole("button", { name: /view details for plex/i }));
    expect(screen.queryByRole("link", { name: "Open" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(startApp).toHaveBeenCalledTimes(2);
  });

  it("uninstalls from the app page after asking", async () => {
    const { uninstallApp } = setup({
      apps: [installedSummaryApp],
      detail: appDetail,
      featuredAppIds: [],
    });

    fireEvent.click(screen.getByRole("button", { name: "Installed1" }));
    fireEvent.click(screen.getByRole("button", { name: /view details for plex/i }));
    expect(screen.getByRole("link", { name: "Open" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Uninstall" }));
    expect(screen.getByText((_, element) => element?.textContent === "Uninstall Plex?")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Uninstall" }).at(-1)!);

    await waitFor(() => {
      expect(uninstallApp).toHaveBeenCalledWith({ appId: "plex", removeVolumes: false });
    });
  });

  it("offers the new version on the app page", () => {
    const { updateApp } = setup({
      apps: [updatableSummaryApp],
      detail: updatableAppDetail,
      featuredAppIds: [],
    });

    fireEvent.click(screen.getByRole("button", { name: "Updates1" }));
    fireEvent.click(screen.getByRole("button", { name: /view details for plex/i }));
    fireEvent.click(screen.getByRole("button", { name: "Update to 1.41.3" }));

    expect(updateApp).toHaveBeenCalledWith({ appId: "plex" });
    expect(screen.getByText("1.41.2")).toBeTruthy();
  });

  it("opens the install settings from the app page", () => {
    setup({ detail: installableAppDetail });

    fireEvent.click(within(within(screen.getByRole("region", { name: "Featured" })).getByRole("article", { name: "Plex" })).getByRole("button", { name: "See the app" }));
    fireEvent.click(screen.getByRole("button", { name: "Change settings first" }));
    expect(screen.getByText("Install Plex")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /close configurator/i }));
    expect(screen.queryByText("Install Plex")).toBeNull();
  });

  it("falls back to the Apps glyph when a logo fails", () => {
    setup();

    const featured = within(screen.getByRole("region", { name: "Featured" })).getByRole("article", { name: "Plex" });
    const logo = featured.querySelector('img[src="https://cdn.example.com/plex.png"]')!;
    fireEvent.error(logo);

    expect(featured.querySelector('img[src="https://cdn.example.com/plex.png"]')).toBeNull();
    expect(featured.querySelector('img[src="/icons/homeio/apps.svg"]')).toBeTruthy();
  });

  it("manages sources: list, switch, add", () => {
    const sources: StoreCatalogSource[] = [
      {
        id: "official-casaos",
        name: "Official CasaOS",
        url: "https://github.com/IceWhaleTech/CasaOS-AppStore",
        kind: "official",
        enabled: true,
        status: "ready",
        sourcePath: "/DATA/AppStore/CasaOS-AppStore",
        suppressedAppIds: [],
        addedAt: "2026-02-23T10:00:00.000Z",
        updatedAt: "2026-02-23T10:00:00.000Z",
        lastSyncedAt: null,
        lastError: null,
      },
      {
        id: "bigbear",
        name: "BigBearCasaOS",
        url: "https://github.com/bigbeartechworld/big-bear-casaos",
        kind: "remote",
        enabled: false,
        status: "ready",
        sourcePath: "/DATA/AppStore/bigbear",
        suppressedAppIds: [],
        addedAt: "2026-02-23T10:00:00.000Z",
        updatedAt: "2026-02-23T10:00:00.000Z",
        lastSyncedAt: null,
        lastError: null,
      },
    ];
    const { sourceActions } = setup({ sources });

    fireEvent.click(screen.getByRole("button", { name: /^Sources/ }));
    expect(screen.getByRole("heading", { level: 1, name: "App sources" })).toBeTruthy();
    expect(screen.getByText("Official")).toBeTruthy();
    expect(screen.getByText("Community")).toBeTruthy();
    expect(screen.getByText("Paused")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Use BigBearCasaOS" }));
    expect(sourceActions.updateSource.mutate).toHaveBeenCalledWith(
      { sourceId: "bigbear", payload: { enabled: true } },
      expect.anything(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Add a source" }));
    const dialog = screen.getByRole("dialog", { name: "Add a source" });
    expect(within(dialog).getByText(/not reviewed by Homeio/)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("Address"), {
      target: { value: "https://github.com/x/store.zip" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add source" }));

    expect(sourceActions.addSource.mutate).toHaveBeenCalledWith(
      { url: "https://github.com/x/store.zip" },
      expect.anything(),
    );
  });
});
