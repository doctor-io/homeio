/* @vitest-environment jsdom */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InstalledApp, StoreAppSummary } from "@/lib/shared/contracts/apps";
import { createTestQueryClient, createWrapper } from "@/test/query-client-wrapper";

const actions = {
  operationsByApp: {},
  startApp: vi.fn(),
  stopApp: vi.fn(),
  restartApp: vi.fn(),
  updateApp: vi.fn(),
  checkAppUpdates: vi.fn(),
  uninstallApp: vi.fn(),
  saveAppSettings: vi.fn(),
};
let tunnel = { enabled: false, running: false, domain: "" };

const COMPOSE = `services:
  uptimekuma:
    image: louislam/uptime-kuma:2.4.0
    container_name: uptimekuma
    ports:
      - "3001:3001"
    volumes:
      - /DATA/AppData/uptimekuma/data:/app/data
    restart: unless-stopped
`;

const installed: InstalledApp = {
  id: "uptimekuma",
  name: "uptimekuma",
  stackName: "uptimekuma",
  composePath: "/DATA/AppData/uptimekuma/docker-compose.yml",
  webUiPort: 3001,
  webUiUrl: null,
  containerName: "uptimekuma",
  logoUrl: "https://cdn.example.com/kuma.png",
  status: "running",
  condition: { condition: "running", exitCode: null },
  activeOperation: null,
  updatedAt: "2026-10-01T00:00:00.000Z",
};

const summary: StoreAppSummary = {
  id: "uptimekuma",
  name: "Uptime Kuma",
  description: "Monitoring",
  platform: "Docker",
  categories: ["Networking"],
  logoUrl: "https://cdn.example.com/kuma.png",
  heroImageUrl: null,
  repositoryUrl: "https://github.com/louislam/uptime-kuma",
  stackFile: "Apps/UptimeKuma/docker-compose.yml",
  status: "installed",
  webUiPort: 3001,
  updateAvailable: true,
  installedImage: "louislam/uptime-kuma:2.4.0",
  image: "louislam/uptime-kuma:2.5.0",
  sourceId: "official",
  sourceName: "Official CasaOS",
  sourceKind: "official",
};

vi.mock("@/modules/apps/hooks/StoreActionsContext", () => ({ useSharedStoreActions: () => actions }));
vi.mock("@/modules/apps/hooks/useInstalledApps", () => ({ useInstalledApps: () => ({ data: [installed] }) }));
vi.mock("@/modules/apps/hooks/useStoreCatalog", () => ({ useStoreCatalog: () => ({ data: { apps: [summary] } }) }));
vi.mock("@/modules/apps/hooks/useAppCompose", () => ({
  useAppCompose: () => ({ data: { compose: COMPOSE, primary: {}, primaryServiceName: "uptimekuma" }, isLoading: false, error: null, refetch: vi.fn() }),
}));
vi.mock("@/modules/apps/components/health-policy-card", () => ({ HealthPolicyCard: () => null }));
vi.mock("@/modules/system/hooks/useQuickStatus", () => ({
  useTailscaleStatus: () => ({ data: { connected: true, dnsName: "box.tail1.ts.net.", hostname: "box" } }),
  useTunnelState: () => tunnel,
}));

import { AppWindow } from "@/modules/apps/components/app-window/app-window";
import { belongsToApp } from "@/modules/apps/components/app-window/app-window-hooks";
import { countChanges } from "@/modules/apps/components/app-window/app-settings-tab";
import type { AppWindowTab } from "@/modules/apps/components/app-window/app-window-model";

class FakeEventSource {
  static last: FakeEventSource | null = null;
  listeners: Record<string, (event: MessageEvent) => void> = {};
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeEventSource.last = this;
  }
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.listeners[type] = listener;
  }
  close() {}
  emit(type: string, data: unknown) {
    this.listeners[type]?.(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
}

const fetchMock = vi.fn();

function setup(tab: AppWindowTab = "overview") {
  const onTabChange = vi.fn();
  const onOpenTerminal = vi.fn();
  const onClose = vi.fn();
  const utils = render(
    <AppWindow appId="uptimekuma" appName="Uptime Kuma" tab={tab} onTabChange={onTabChange} onOpenTerminal={onOpenTerminal} onClose={onClose} />,
    { wrapper: createWrapper(createTestQueryClient()) },
  );
  return { ...utils, onTabChange, onOpenTerminal, onClose };
}

describe("app window", () => {
  beforeEach(() => {
    for (const fn of Object.values(actions)) if (typeof fn === "function") fn.mockReset().mockResolvedValue(undefined);
    tunnel = { enabled: false, running: false, domain: "" };
    vi.stubGlobal("EventSource", FakeEventSource);
    fetchMock.mockReset().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/v1/docker/stats") {
        return {
          ok: true,
          json: async () => ({
            data: {
              daemonAvailable: true,
              containers: [
                { id: "a", name: "uptimekuma", state: "running", cpuPercent: 1.5, memoryUsed: 150e6, memoryLimit: 1e9, memoryPercent: 15, networkRx: 10, networkTx: 10, blockRead: 0, blockWrite: 0 },
                { id: "b", name: "other", state: "running", cpuPercent: 50, memoryUsed: 1, memoryLimit: 1, memoryPercent: 1, networkRx: 0, networkTx: 0, blockRead: 0, blockWrite: 0 },
              ],
            },
          }),
        };
      }
      if (url.startsWith("/api/v1/settings/cloudflare-tunnel/exposures")) {
        if (init?.method === "PUT") {
          return { ok: true, json: async () => ({ data: { appId: "uptimekuma", exposed: true, subdomain: "kuma", publicUrl: "https://kuma.example.com", name: "Uptime Kuma", port: 3001 } }) };
        }
        return { ok: true, json: async () => ({ data: [{ appId: "uptimekuma", name: "Uptime Kuma", port: 3001, subdomain: "kuma", exposed: false, publicUrl: null }] }) };
      }
      return { ok: false, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  it("offers Start in place of Open when the app is stopped", () => {
    Object.assign(installed, { status: "stopped", condition: { condition: "stopped", exitCode: 0 } });
    try {
      setup();
      expect(screen.queryByRole("link", { name: "Open" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Start" }));
      expect(actions.startApp).toHaveBeenCalledWith("uptimekuma");
    } finally {
      Object.assign(installed, { status: "running", condition: { condition: "running", exitCode: null } });
    }
  });

  it("shows the overview from the canvas", async () => {
    setup();
    expect(screen.getByRole("heading", { level: 1, name: "Uptime Kuma" })).toBeTruthy();
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getByText("Networking · louislam/uptime-kuma:2.4.0 · installed from the Official CasaOS catalogue")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open" }).getAttribute("href")).toMatch(/:3001$/);

    // Only this app's container counts.
    await waitFor(() => expect(within(screen.getByRole("article", { name: "CPU" })).getByText("1.5%")).toBeTruthy());
    expect(within(screen.getByRole("article", { name: "Memory" })).getByText("150 MB of 1.0 GB")).toBeTruthy();

    const access = screen.getByRole("region", { name: "Access" });
    expect(within(access).getByText("localhost:3001")).toBeTruthy();
    expect(within(access).getByText("box.tail1.ts.net:3001")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Storage" })).getByText("Mounted at /app/data")).toBeTruthy();
  });

  it("runs the app's actions", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Update to 2.5.0" }));
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(actions.updateApp).toHaveBeenCalledWith({ appId: "uptimekuma" });
    expect(actions.restartApp).toHaveBeenCalledWith("uptimekuma");
    expect(actions.stopApp).toHaveBeenCalledWith("uptimekuma");
  });

  it("streams the app's log", () => {
    setup();
    expect(FakeEventSource.last?.url).toBe("/api/v1/apps/uptimekuma/logs/stream?container=uptimekuma");
    act(() =>
      FakeEventSource.last!.emit("log.line", { timestamp: "2026-10-07T01:09:19Z", stream: "stdout", message: "Welcome to Uptime Kuma" }),
    );
    expect(screen.getByText(/Welcome to Uptime Kuma/)).toBeTruthy();
    expect(screen.getByText("Live")).toBeTruthy();
  });

  it("puts its tabs in the title bar order of the canvas", () => {
    const { onTabChange } = setup();
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs).toEqual(["Overview", "Settings", "Network and access", "Storage", "Logs"]);
    fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
    expect(onTabChange).toHaveBeenCalledWith("settings");
  });

  it("saves a changed tag and restarts, then closes so the desktop icon shows the progress", async () => {
    const { onClose } = setup("settings");
    expect(screen.getByText("No changes")).toBeTruthy();
    fireEvent.change(within(screen.getByRole("region", { name: "Container" })).getByLabelText("Tag"), { target: { value: "2.5.0" } });
    expect(screen.getByText(/^1 change · saving recreates the container/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save and restart" }));

    await waitFor(() => expect(actions.saveAppSettings).toHaveBeenCalled());
    const payload = actions.saveAppSettings.mock.calls[0]![0] as { appId: string; composeSource: string };
    expect(payload.appId).toBe("uptimekuma");
    expect(payload.composeSource).toContain("louislam/uptime-kuma:2.5.0");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("changes the icon without restarting the app", async () => {
    setup("settings");
    fireEvent.change(screen.getByLabelText("Icon"), { target: { value: "javascript:alert(1)" } });
    expect(screen.getByText("Use an address starting with http:// or https://.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Icon"), { target: { value: "https://example.com/kuma.png" } });
    expect(screen.getByText("1 change")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(actions.saveAppSettings).toHaveBeenCalled());
    const payload = actions.saveAppSettings.mock.calls[0]![0] as { iconUrl: string | null; composeSource?: string };
    expect(payload.iconUrl).toBe("https://example.com/kuma.png");
    expect(payload.composeSource).toBeUndefined();
  });

  it("stays open with the error when the save fails", async () => {
    actions.saveAppSettings.mockRejectedValueOnce(new Error("Invalid settings payload"));
    const { onClose } = setup("settings");
    fireEvent.change(within(screen.getByRole("region", { name: "Container" })).getByLabelText("Tag"), { target: { value: "2.5.0" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and restart" }));
    expect(await screen.findByText("Invalid settings payload")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("turns the public address on through the tunnel", async () => {
    tunnel = { enabled: true, running: true, domain: "example.com" };
    setup("network");
    const publicCard = await screen.findByRole("article", { name: "Public address" });
    const toggle = within(publicCard).getByRole("switch", { name: "Public address" });
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    fireEvent.click(toggle);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/settings/cloudflare-tunnel/exposures",
        expect.objectContaining({ method: "PUT", body: JSON.stringify({ appId: "uptimekuma", exposed: true, subdomain: "kuma" }) }),
      ),
    );
    expect(within(screen.getByRole("article", { name: "Home network" })).getByRole("switch").hasAttribute("disabled")).toBe(true);
  });

  it("lets phone apps in through homeio.me, one app at a time", async () => {
    const remote = (access: string) => ({
      enabled: true, connected: true, account: null,
      apps: [{ appId: "uptimekuma", name: "Uptime Kuma", iconUrl: null, host: "uptimekuma.me.homeio.me", enabled: true, access }],
    });
    const others = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      url === "/api/v1/settings/remote-access"
        ? { ok: true, json: async () => ({ data: remote(init?.method === "PATCH" ? "anyone" : "signed-in") }) }
        : others(url, init),
    );
    setup("network");
    const rule = await screen.findByRole("radiogroup", { name: "Who can open it through homeio.me" });
    expect(within(rule).getByRole("radio", { name: /People signed in to Homeio/ }).getAttribute("aria-checked")).toBe("true");
    const anyone = within(rule).getByRole("radio", { name: /Anyone with the address/ });
    fireEvent.click(anyone);
    await waitFor(() => expect(anyone.getAttribute("aria-checked")).toBe("true"));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/settings/remote-access",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ appId: "uptimekuma", access: "anyone" }) }),
    );
  });
});

describe("app window helpers", () => {
  it("finds an app's containers by name or compose project", () => {
    expect(belongsToApp({ name: "/kuma" }, { containerName: "kuma", stackName: null })).toBe(true);
    expect(belongsToApp({ name: "immich-server-1" }, { containerName: null, stackName: "immich" })).toBe(true);
    expect(belongsToApp({ name: "immichx-1" }, { containerName: null, stackName: "immich" })).toBe(false);
  });

  it("counts changed settings, not rewritten lines", () => {
    const base = {
      dockerImage: "x:1",
      restartPolicy: "always",
      ports: [{ id: "p", host: "80", container: "80", protocol: "TCP" as const }],
      volumes: [],
      envVars: [{ id: "e", key: "TZ", value: "UTC" }],
      network: "bridge",
      webUi: { protocol: "http", host: "", port: "80", path: "" },
    };
    const state = (patch: object) => ({ ...base, ...patch }) as unknown as Parameters<typeof countChanges>[0];
    expect(countChanges(state({}), state({ ports: [{ id: "other", host: "80", container: "80", protocol: "TCP" }] }))).toBe(0);
    expect(countChanges(state({}), state({ dockerImage: "x:2" }))).toBe(1);
    expect(countChanges(state({}), state({ dockerImage: "x:2", envVars: [] }))).toBe(2);
    // Moving to the server's network drops the ports: still one change.
    const onHost = { network: "host", ports: [] };
    expect(countChanges(state({}), state(onHost))).toBe(1);
    expect(countChanges(state(onHost), state({ ...onHost, webUi: { ...base.webUi, port: "8123" } }))).toBe(1);
    expect(countChanges(state(onHost), state({ ...onHost, ports: [{ id: "p", host: "80", container: "80", protocol: "TCP" }] }))).toBe(0);
  });
});
