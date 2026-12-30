/* @vitest-environment jsdom */

import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InstalledApp, StoreAppSummary } from "@/lib/shared/contracts/apps";
import type { ContainerStats } from "@/lib/shared/contracts/docker";
import type * as MetricsHistory from "@/lib/shared/metrics-history";

const kuma: InstalledApp = {
  id: "uptimekuma",
  name: "uptimekuma",
  stackName: "uptimekuma",
  composePath: "/DATA/AppData/uptimekuma/docker-compose.yml",
  webUiPort: 3001,
  webUiUrl: null,
  containerName: "uptimekuma",
  logoUrl: null,
  status: "running",
  condition: { condition: "running", exitCode: null },
  activeOperation: null,
  updatedAt: "2026-10-01T00:00:00.000Z",
};
const vault: InstalledApp = {
  ...kuma,
  id: "vaultwarden",
  name: "Vaultwarden",
  stackName: "vaultwarden",
  containerName: "vaultwarden",
  webUiPort: 8000,
  status: "stopped",
  condition: { condition: "crashed", exitCode: 1 },
};
const summary = { id: "uptimekuma", name: "Uptime Kuma", logoUrl: "https://x/kuma.png", updateAvailable: false, image: "louislam/uptime-kuma:2", installedImage: "louislam/uptime-kuma:2" } as StoreAppSummary;

const container = (patch: Partial<ContainerStats>): ContainerStats => ({
  id: "c1",
  name: "uptimekuma",
  state: "running",
  cpuPercent: 2.5,
  memoryUsed: 150e6,
  memoryLimit: 1e9,
  memoryPercent: 15,
  networkRx: 0,
  networkTx: 0,
  blockRead: 0,
  blockWrite: 0,
  status: "Up 3 days (healthy)",
  publishedPorts: [{ port: 3001, protocol: "tcp" }],
  ...patch,
});

const stats = [
  container({}),
  container({ id: "c2", name: "vaultwarden", state: "exited", cpuPercent: 0, memoryUsed: 0, status: "Exited (1) 2 minutes ago", publishedPorts: [] }),
  container({ id: "c3", name: "portainer", cpuPercent: 0.4, memoryUsed: 40e6, status: "Up 5 hours", publishedPorts: [{ port: 9443, protocol: "tcp" }] }),
];

const actions = { restartApp: vi.fn(), stopApp: vi.fn(), startApp: vi.fn() };

vi.mock("@/modules/system/hooks/useSystemMetrics", () => ({
  useSystemMetrics: () => ({
    data: {
      timestamp: "2026-10-07T10:00:00.000Z",
      uptimeSeconds: 3 * 86_400 + 9 * 3_600,
      memory: { usedBytes: 3.1 * 1024 ** 3, totalBytes: 8 * 1024 ** 3, usedPercent: 39 },
      storage: { usedPercent: 40, volumes: [{ device: "/dev/nvme1n1p1", usedBytes: 577e9, totalBytes: 931e9 }] },
      wifi: { connected: false },
    },
  }),
}));
vi.mock("@/lib/shared/metrics-history", async (original) => ({
  ...(await original<typeof MetricsHistory>()),
  toHistoryPoint: () => ({ t: Date.parse("2026-10-07T10:00:00.000Z"), cpuPercent: 12, memoryPercent: 39, temperatureCelsius: 58, gpuPercent: null, downloadMbps: 4.2, uploadMbps: 0.6, diskReadMBps: 1, diskWriteMBps: 0.5 }),
}));
vi.mock("@/modules/system/hooks/useMetricsHistory", () => ({
  useMetricsHistory: () => ({
    intervalSeconds: 5,
    points: [
      { t: Date.parse("2026-10-07T09:55:00.000Z"), cpuPercent: 6, memoryPercent: 38, temperatureCelsius: 54, gpuPercent: null, downloadMbps: 2, uploadMbps: 0.2, diskReadMBps: 0, diskWriteMBps: 0 },
      { t: Date.parse("2026-10-07T10:00:00.000Z"), cpuPercent: 12, memoryPercent: 39, temperatureCelsius: 58, gpuPercent: null, downloadMbps: 38, uploadMbps: 0.6, diskReadMBps: 1, diskWriteMBps: 0.5 },
    ],
  }),
}));
vi.mock("@/modules/system/hooks/useAppAvailability", () => ({
  useAppAvailability: () => ({
    data: { runningSamples: 9, unavailableSamples: 1, unknownSamples: 4, lastSampleAt: null },
    isError: false, isPending: false,
  }),
}));
vi.mock("@/modules/system/hooks/useHostProcesses", () => ({
  useHostProcesses: () => ({
    isError: false,
    data: {
      total: 212,
      running: 2,
      containerOnly: false,
      processes: [
        { pid: 812, name: "dockerd", command: "/usr/bin/dockerd -H fd://", user: "root", state: "sleeping", cpu: 1.5, memoryBytes: 90e6, startedAt: "2026-11-08 08:00:00" },
        { pid: 77, name: "sshd", command: "sshd: /usr/sbin/sshd -D", user: "root", state: "sleeping", cpu: 0, memoryBytes: 8e6, startedAt: null },
      ],
    },
  }),
}));
vi.mock("@/modules/system/hooks/useDockerStats", () => ({ useDockerStats: () => ({ stats, daemonAvailable: true }) }));
vi.mock("@/modules/apps/hooks/useInstalledApps", () => ({ useInstalledApps: () => ({ data: [kuma, vault] }) }));
vi.mock("@/modules/apps/hooks/useStoreCatalog", () => ({ useStoreCatalog: () => ({ data: { apps: [summary] } }) }));
vi.mock("@/modules/apps/hooks/StoreActionsContext", () => ({ useSharedStoreActions: () => actions }));
vi.mock("@/modules/system/hooks/useQuickStatus", () => ({
  // Today at 03:04 in local time, as the subtitle reads it.
  useBackupsState: () => {
    const at = new Date();
    at.setHours(3, 4, 0, 0);
    return { data: { backups: [{ createdAt: at.toISOString(), status: "completed" }] } };
  },
  useTailscaleStatus: () => ({ data: { connected: true, dnsName: "box.tail1.ts.net." } }),
}));
vi.mock("@/modules/system/hooks/useNetworkOverview", () => ({
  useNetworkOverview: () => ({
    isLoading: false,
    data: {
      inContainer: false,
      gateway: "192.168.1.254",
      dnsServers: ["192.168.1.43"],
      interfaces: [
        { iface: "eth0", kind: "wired", up: true, isDefault: true, ip4: "192.168.1.43", ip6: null, mac: "bc:24:11:5e:0a:9c", speedMbps: 1000, rxBytes: 182e9, txBytes: 41e9 },
        { iface: "docker0", kind: "other", up: false, isDefault: false, ip4: null, ip6: null, mac: null, speedMbps: null, rxBytes: null, txBytes: null },
      ],
    },
  }),
}));
vi.mock("@/modules/system/hooks/useDiskMonitor", () => ({
  useDiskMonitor: () => ({
    isLoading: false,
    data: {
      disks: [
        { name: "nvme1n1", device: "/dev/nvme1n1", model: "980", vendor: "Samsung", sizeBytes: 1e12, mediaType: "nvme", transport: "nvme", isRemovable: false, readBytesPerSec: 48e6, writeBytesPerSec: 8e6, health: "healthy", temperatureCelsius: 44, powerOnHours: 2105, partitions: [{ name: "nvme1n1p1", mountpoint: "/DATA", fstype: "ext4", sizeBytes: 1e12 }] },
      ],
    },
  }),
}));

vi.mock("@/modules/system/hooks/useBootHistory", () => ({
  useBootHistory: () => ({ data: { status: "available", reason: null, uptimeSeconds: 90000, estimatedBootAt: "2026-12-27T00:00:00Z", sessions: [], limit: 30, checkedAt: "2026-12-28T01:00:00Z" }, isFetching: false }),
}));

import { Monitor } from "@/modules/system/components/monitor";
import { buildMonitorRows, formatUptime, healthTitle, upFor } from "@/modules/system/components/monitor/monitor-model";
import { linkSpeed } from "@/modules/system/components/monitor/monitor-network";

describe("Monitor", () => {
  it("shows sample-based availability without counting unknown samples", () => {
    render(<Monitor />);
    fireEvent.click(screen.getByRole("tab", { name: "Apps" }));
    expect(screen.getByText("Observed availability (24h)")).toBeTruthy();
    expect(screen.getByText("90.0%")).toBeTruthy();
    expect(screen.getByText(/9 running, 1 not running or unhealthy, 4 unknown samples/)).toBeTruthy();
  });

  beforeEach(() => {
    for (const fn of Object.values(actions)) fn.mockReset().mockResolvedValue(undefined);
  });

  it("opens on the overview from the canvas", () => {
    render(<Monitor />);
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Overview", "Apps", "Network", "Disks", "Services", "Boot history"]);
    expect(screen.getByRole("heading", { level: 1, name: "Vaultwarden needs attention" })).toBeTruthy();
    expect(screen.getByText(/1 app running · up 3 days 9 h · last backup today at 03:04/)).toBeTruthy();

    const cpu = screen.getByRole("article", { name: "CPU" });
    expect(within(cpu).getByText("12")).toBeTruthy();
    expect(within(cpu).getByText("Average 9% · peak 12%")).toBeTruthy();
    expect(within(screen.getByRole("article", { name: "Memory" })).getByText("of 8 GB")).toBeTruthy();
    expect(within(screen.getByRole("article", { name: "Network" })).getByText("Upload 0.6 Mbps · peak 38 Mbps")).toBeTruthy();
    // No GPU reading on this host, so no GPU card.
    expect(screen.queryByRole("article", { name: "GPU" })).toBeNull();

    const table = screen.getByRole("article", { name: "Apps" });
    expect(within(table).getByText("Uptime Kuma")).toBeTruthy();
    expect(within(table).getByText("3 days")).toBeTruthy();
    expect(within(table).getByText("Crashed (1)")).toBeTruthy();
  });

  it("opens the read-only boot history tab", () => {
    render(<Monitor />);
    fireEvent.click(screen.getByRole("tab", { name: "Boot history" }));
    expect(screen.getByRole("heading", { name: "Boot history" })).toBeTruthy();
    expect(screen.getByText("1 d 1 h")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /restart|shutdown/i })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Overview" }));
    expect(screen.queryByRole("heading", { name: "Boot history" })).toBeNull();
  });

  it("lists apps and containers, with details for the one needing attention", () => {
    const onOpenApp = vi.fn();
    render(<Monitor onOpenApp={onOpenApp} />);
    fireEvent.click(screen.getByRole("tab", { name: "Apps" }));

    const details = screen.getByRole("complementary", { name: "Vaultwarden" });
    expect(within(details).getByText("Exited with code 1. Restart it, or read its logs to see why.")).toBeTruthy();
    fireEvent.click(within(details).getByRole("button", { name: "Start" }));
    expect(actions.startApp).toHaveBeenCalledWith("vaultwarden");
    fireEvent.click(within(details).getByRole("button", { name: "View logs" }));
    expect(onOpenApp).toHaveBeenCalledWith(expect.objectContaining({ appId: "vaultwarden" }), "logs");

    fireEvent.click(screen.getByRole("button", { name: "Containers · 3" }));
    fireEvent.change(screen.getByLabelText("Filter"), { target: { value: "9443" } });
    const list = screen.getByRole("article", { name: "Containers" });
    expect(within(list).getByText("portainer")).toBeTruthy();
    expect(within(list).queryByText("uptimekuma")).toBeNull();
  });

  it("lists the server's processes under System", () => {
    render(<Monitor />);
    fireEvent.click(screen.getByRole("tab", { name: "Apps" }));
    fireEvent.click(screen.getByRole("button", { name: "System · 212" }));

    const details = screen.getByRole("complementary", { name: "dockerd" });
    expect(within(details).getByText("/usr/bin/dockerd -H fd://")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Filter"), { target: { value: "sshd" } });
    const list = screen.getByRole("article", { name: "System" });
    expect(within(list).getByText("sshd")).toBeTruthy();
    expect(within(list).queryByText("dockerd")).toBeNull();
  });

  it("shows interfaces and the ports open to the network", () => {
    render(<Monitor />);
    fireEvent.click(screen.getByRole("tab", { name: "Network" }));
    const eth0 = screen.getByRole("article", { name: "eth0" });
    expect(within(eth0).getByText("Up · 1 Gb/s")).toBeTruthy();
    expect(within(eth0).getByText("↓ 182 GB ↑ 41 GB")).toBeTruthy();
    expect(screen.queryByRole("article", { name: "docker0" })).toBeNull();

    const ports = screen.getByRole("article", { name: "Open to the network" });
    expect(within(ports).getByText("3001").nextSibling?.textContent).toBe("Uptime Kuma");
    expect(within(ports).getByText("9443").nextSibling?.textContent).toBe("portainer");
    expect(within(ports).getAllByText("LAN and tailnet").length).toBeGreaterThan(0);
  });

  it("shows each disk with its use and health", () => {
    const onOpenDiskManager = vi.fn();
    render(<Monitor onOpenDiskManager={onOpenDiskManager} />);
    fireEvent.click(screen.getByRole("tab", { name: "Disks" }));
    const disk = screen.getByRole("article", { name: "nvme1n1" });
    expect(within(disk).getByText("Samsung 980 · 1.0 TB · /DATA")).toBeTruthy();
    expect(within(disk).getByText("Healthy")).toBeTruthy();
    expect(within(disk).getByText("577 GB used · 354 GB free")).toBeTruthy();
    expect(within(disk).getByText("48 MB/s")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Storage" }));
    expect(onOpenDiskManager).toHaveBeenCalled();
  });
});

describe("monitor model", () => {
  it("reads how long a container has been up", () => {
    expect(upFor("Up 3 days (healthy)")).toBe("3 days");
    expect(upFor("Up About an hour")).toBe("1 hour");
    expect(upFor("Exited (1) 2 minutes ago")).toBeNull();
  });

  it("adds an app's containers together and keeps the others apart", () => {
    const rows = buildMonitorRows({
      stats: [container({}), container({ id: "c9", name: "uptimekuma-db-1", cpuPercent: 1, memoryUsed: 50e6, publishedPorts: [] }), container({ id: "c3", name: "portainer" })],
      apps: [kuma],
      summaries: [summary],
      rates: new Map([["uptimekuma", 1000], ["uptimekuma-db-1", 500]]),
    });
    expect(rows.apps[0]).toMatchObject({ name: "Uptime Kuma", containerCount: 2, cpu: 3.5, memoryUsed: 200e6, networkRate: 1500, ports: [3001] });
    expect(rows.containers.map((row) => row.name)).toEqual(["portainer", "uptimekuma", "uptimekuma-db-1"]);
  });

  it("titles the overview by what matters most", () => {
    expect(healthTitle({ attention: [], storagePercent: 95, daemonDown: false })).toBe("Storage is almost full");
    expect(healthTitle({ attention: [], storagePercent: 40, daemonDown: true })).toBe("Docker isn’t answering");
    expect(healthTitle({ attention: [], storagePercent: 40, memoryPercent: 99, daemonDown: false })).toBe("Memory is almost full");
    expect(healthTitle({ attention: [], storagePercent: 40, daemonDown: false })).toBe("Everything’s fine");
  });

  it("formats uptime and link speed the canvas way", () => {
    expect(formatUptime(3 * 86_400 + 9 * 3_600)).toBe("3 days 9 h");
    expect(formatUptime(5 * 3_600 + 12 * 60)).toBe("5 h 12 min");
    expect(linkSpeed(1000)).toBe("1 Gb/s");
    expect(linkSpeed(2500)).toBe("2.5 Gb/s");
    expect(linkSpeed(338.55)).toBe("339 Mb/s");
  });
});
