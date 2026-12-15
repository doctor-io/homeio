/* @vitest-environment jsdom */

import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { MetricsHistoryPoint, SystemMetricsSnapshot } from "@/lib/shared/contracts/system";
import { MonitorOverview } from "@/modules/system/components/monitor/monitor-overview";

vi.mock("@/modules/system/hooks/useQuickStatus", () => ({ useBackupsState: () => ({ data: { backups: [] } }) }));

const T = Date.parse("2026-10-07T10:00:00.000Z");

function point(t: number, gpuPercent: number | null): MetricsHistoryPoint {
  return { t, cpuPercent: 5, memoryPercent: 50, temperatureCelsius: 40, gpuPercent, downloadMbps: 0, uploadMbps: 0, diskReadMBps: 0, diskWriteMBps: 0 };
}

function renderOverview(gpu: number | null) {
  const points = [point(T - 5_000, gpu === null ? null : 20), point(T, gpu)];
  const metrics = {
    uptimeSeconds: 60,
    memory: { usedBytes: 1, totalBytes: 2, usedPercent: 50 },
    gpu: { usagePercent: gpu },
  } as unknown as SystemMetricsSnapshot;
  render(
    <MonitorOverview
      metrics={metrics}
      livePoint={points[1]}
      chart={{ points, rangeMs: 15 * 60_000, now: T, gapMs: 15_000 }}
      range="15m"
      onRange={() => {}}
      rows={[]}
      daemonDown={false}
    />,
  );
}

describe("monitor overview GPU card", () => {
  it("charts GPU use when the host reports it", () => {
    renderOverview(60);
    const gpu = screen.getByRole("article", { name: "GPU" });
    expect(within(gpu).getByText("60")).toBeTruthy();
    expect(within(gpu).getByText("Average 40% · peak 60%")).toBeTruthy();
  });

  it("leaves the card out when no GPU reports utilisation", () => {
    renderOverview(null);
    expect(screen.queryByRole("article", { name: "GPU" })).toBeNull();
    expect(screen.getByRole("article", { name: "CPU" })).toBeTruthy();
  });
});
