import { describe, expect, it, vi } from "vitest";
import { createBatteryAlerts } from "@/lib/server/modules/system/battery-alerts";

const plugged = { hasBattery: true, acConnected: true, percent: 80, isCharging: true };
const unplugged = { ...plugged, acConnected: false, isCharging: false };

describe("battery alerts", () => {
  it("reports loss of AC once per outage, independently of the browser", async () => {
    const notify = vi.fn(async (_input: { title: string }) => undefined);
    const check = createBatteryAlerts(notify);
    await check(plugged);
    await check(unplugged);
    await check(unplugged);
    await check(plugged);
    await check(unplugged);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: "Server is running on battery" }));
  });

  it("warns about low battery once, with hysteresis, and rearms on AC", async () => {
    const notify = vi.fn(async (_input: { title: string }) => undefined);
    const check = createBatteryAlerts(notify);
    for (const percent of [21, 20, 19, 21, 20, 25, 20]) await check({ ...unplugged, percent });
    await check({ ...plugged, percent: 19 });
    await check({ ...unplugged, percent: 19 });
    expect(notify.mock.calls.filter(([input]) => input.title === "Server battery is low")).toHaveLength(3);
  });

  it("ignores battery-less systems, unknown AC, and unknown charge", async () => {
    const notify = vi.fn(async (_input: { title: string }) => undefined);
    const check = createBatteryAlerts(notify);
    await check({ ...unplugged, hasBattery: false, percent: 5 });
    await check({ ...unplugged, acConnected: null, percent: 5 });
    await check({ ...unplugged, percent: null });
    await check({ ...unplugged, percent: -1 });
    expect(notify).not.toHaveBeenCalled();
  });

  it("retries a failed notification and suppresses concurrent checks", async () => {
    const notify = vi.fn(async (_input: { title: string }) => undefined);
    notify.mockRejectedValueOnce(new Error("database unavailable")).mockResolvedValue(undefined);
    const check = createBatteryAlerts(notify);
    const low = { ...unplugged, percent: 10 };
    await expect(check(low)).rejects.toThrow("database unavailable");
    await Promise.all([check(low), check(low)]);
    expect(notify).toHaveBeenCalledTimes(2);
  });
});
