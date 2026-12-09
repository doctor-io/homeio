import { describe, expect, it } from "vitest";
import type { SystemMetricsSnapshot } from "@/lib/shared/contracts/system";
import { readStorageAlert, readSummaryMetrics } from "@/modules/system/components/mobile-server-summary";

const GB = 1024 ** 3;

function snapshot(usedPercent: number): SystemMetricsSnapshot {
  return {
    cpu: { normalizedPercent: 2.1 },
    memory: { usedPercent: 6.7 },
    storage: { mountPath: "/DATA", totalBytes: 252 * GB, availableBytes: 252 * GB * (1 - usedPercent / 100), usedBytes: 0, usedPercent },
  } as SystemMetricsSnapshot;
}

describe("mobile server summary", () => {
  it("reads CPU, memory and disk, leaving missing readings empty", () => {
    expect(readSummaryMetrics(snapshot(77)).map((metric) => metric.percent)).toEqual([2.1, 6.7, 77]);
    expect(readSummaryMetrics(undefined).map((metric) => metric.percent)).toEqual([null, null, null]);
  });

  it("warns as the main disk fills up", () => {
    expect(readStorageAlert(snapshot(77))).toBeNull();
    expect(readStorageAlert(snapshot(88))).toMatchObject({ level: "warning", title: "Storage almost full", detail: "30.2 GB left of 252.0 GB on /DATA" });
    expect(readStorageAlert(snapshot(97))?.level).toBe("critical");
    expect(readStorageAlert(undefined)).toBeNull();
  });
});
