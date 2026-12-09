import { describe, expect, it } from "vitest";
import type { SmartDiskInfo } from "@/lib/shared/contracts/system";
import {
  DISK_ALERT_REPEAT_MS,
  evaluateDiskHealth,
  type DiskHealthAlertState,
} from "@/lib/server/modules/system/disk-health-rules";

function disk(overrides: Partial<SmartDiskInfo> = {}): SmartDiskInfo {
  return {
    device: "/dev/sda",
    name: "WD Red",
    vendor: "Western Digital",
    type: "HD",
    sizeBytes: 4_000_000_000_000,
    status: "healthy",
    smartStatus: "Ok",
    temperatureCelsius: 38,
    powerOnHours: 1200,
    ...overrides,
  };
}

const empty: DiskHealthAlertState = new Map();

describe("evaluateDiskHealth", () => {
  it("stays quiet for a healthy, cool disk", () => {
    const { alerts, state } = evaluateDiskHealth([disk()], empty, 0);
    expect(alerts).toEqual([]);
    expect(state.size).toBe(0);
  });

  it("reports a failing SMART status once, then again a day later", () => {
    const failing = disk({ status: "degraded", smartStatus: "Predicted failure" });

    const first = evaluateDiskHealth([failing], empty, 1000);
    expect(first.alerts).toHaveLength(1);
    expect(first.alerts[0]).toMatchObject({ issue: "smart-failing", kind: "error", device: "/dev/sda" });
    expect(first.alerts[0].body).toContain("Predicted failure");

    const soon = evaluateDiskHealth([failing], first.state, 1000 + 60_000);
    expect(soon.alerts).toEqual([]);

    const nextDay = evaluateDiskHealth([failing], soon.state, 1000 + DISK_ALERT_REPEAT_MS);
    expect(nextDay.alerts.map((a) => a.issue)).toEqual(["smart-failing"]);
  });

  it("says so when a failing disk reports healthy again", () => {
    const first = evaluateDiskHealth([disk({ status: "degraded" })], empty, 0);
    const recovered = evaluateDiskHealth([disk()], first.state, 10);
    expect(recovered.alerts).toMatchObject([{ issue: "recovered", kind: "success" }]);
    expect(recovered.state.size).toBe(0);
  });

  it("uses a lower temperature limit for hard drives than for SSDs", () => {
    const hotHdd = evaluateDiskHealth([disk({ temperatureCelsius: 56 })], empty, 0);
    expect(hotHdd.alerts).toMatchObject([{ issue: "too-hot", kind: "warning" }]);

    const warmSsd = evaluateDiskHealth([disk({ type: "SSD", temperatureCelsius: 56 })], empty, 0);
    expect(warmSsd.alerts).toEqual([]);

    const hotNvme = evaluateDiskHealth([disk({ type: "NVMe", temperatureCelsius: 72 })], empty, 0);
    expect(hotNvme.alerts.map((a) => a.issue)).toEqual(["too-hot"]);
  });

  it("does not repeat the heat alert while the disk hovers around the limit", () => {
    const hot = evaluateDiskHealth([disk({ temperatureCelsius: 56 })], empty, 0);
    const slightlyCooler = evaluateDiskHealth([disk({ temperatureCelsius: 52 })], hot.state, 60_000);
    expect(slightlyCooler.alerts).toEqual([]);
    expect(slightlyCooler.state.get("/dev/sda")?.["too-hot"]).toBe(0);

    const hotAgain = evaluateDiskHealth([disk({ temperatureCelsius: 56 })], slightlyCooler.state, 120_000);
    expect(hotAgain.alerts).toEqual([]);

    const cool = evaluateDiskHealth([disk({ temperatureCelsius: 45 })], hotAgain.state, 180_000);
    expect(cool.state.size).toBe(0);
    const hotOnceMore = evaluateDiskHealth([disk({ temperatureCelsius: 56 })], cool.state, 240_000);
    expect(hotOnceMore.alerts.map((a) => a.issue)).toEqual(["too-hot"]);
  });

  it("repeats the daily heat reminder only while the disk is over its limit", () => {
    const first = evaluateDiskHealth([disk({ temperatureCelsius: 57 })], empty, 0);
    expect(first.alerts).toHaveLength(1);

    // A day later at 52 °C: still inside the hysteresis band, but not above
    // the 55 °C rating, so no "above the rated" reminder yet.
    const inBand = evaluateDiskHealth([disk({ temperatureCelsius: 52 })], first.state, DISK_ALERT_REPEAT_MS + 1);
    expect(inBand.alerts).toEqual([]);
    expect(inBand.state.get("/dev/sda")?.["too-hot"]).toBe(0);

    // Back over the limit: the reminder is due and accurate.
    const over = evaluateDiskHealth([disk({ temperatureCelsius: 56 })], inBand.state, DISK_ALERT_REPEAT_MS + 2);
    expect(over.alerts).toHaveLength(1);
    expect(over.alerts[0]?.body).toContain("56 °C, above the 55 °C");
  });

  it("keeps the history of a disk that disappeared", () => {
    const first = evaluateDiskHealth([disk({ status: "degraded" })], empty, 0);
    const unplugged = evaluateDiskHealth([], first.state, 60_000);
    expect(unplugged.state.get("/dev/sda")).toEqual({ "smart-failing": 0 });
    const back = evaluateDiskHealth([disk({ status: "degraded" })], unplugged.state, 120_000);
    expect(back.alerts).toEqual([]);
  });

  it("ignores disks without a temperature reading", () => {
    const { alerts } = evaluateDiskHealth([disk({ temperatureCelsius: null })], empty, 0);
    expect(alerts).toEqual([]);
  });

  it("keeps what was reported through an unreadable sample", () => {
    const failingHot = disk({ status: "degraded", temperatureCelsius: 60 });
    const first = evaluateDiskHealth([failingHot], empty, 0);
    expect(first.alerts.map((a) => a.issue)).toEqual(["smart-failing", "too-hot"]);

    const unreadable = evaluateDiskHealth(
      [disk({ status: "unknown", temperatureCelsius: null })],
      first.state,
      60_000,
    );
    expect(unreadable.alerts).toEqual([]);
    expect(unreadable.state.get("/dev/sda")).toEqual({ "smart-failing": 0, "too-hot": 0 });

    const again = evaluateDiskHealth([failingHot], unreadable.state, 120_000);
    expect(again.alerts).toEqual([]);

    const recovered = evaluateDiskHealth([disk()], unreadable.state, 180_000);
    expect(recovered.alerts.map((a) => a.issue)).toEqual(["recovered"]);
  });
});

