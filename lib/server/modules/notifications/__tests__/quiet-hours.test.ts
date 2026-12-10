import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/modules/system/settings-store", () => ({}));

import { isQuiet, parseQuietHours } from "@/lib/server/modules/notifications/quiet-hours";

const at = (day: number, time: string) => {
  // 2026-11-08 is a Sunday (day 0).
  const d = new Date(2026, 10, 8 + day, Number(time.slice(0, 2)), Number(time.slice(3)));
  return d;
};
const night = parseQuietHours({ enabled: true, from: "23:00", to: "07:00", days: [1, 2, 3, 4, 5] });

describe("quiet hours", () => {
  it("covers a night that crosses midnight, as the day it started", () => {
    expect(isQuiet(night, "info", at(1, "23:30"))).toBe(true); // Monday night
    expect(isQuiet(night, "info", at(2, "06:59"))).toBe(true); // still Monday's night
    expect(isQuiet(night, "info", at(2, "07:00"))).toBe(false);
    expect(isQuiet(night, "info", at(1, "06:00"))).toBe(false); // Sunday's night is off
    expect(isQuiet(night, "info", at(6, "02:00"))).toBe(true); // Friday's night, on Saturday
  });

  it("lets red alerts ring when asked, and does nothing when off", () => {
    expect(isQuiet({ ...night, ringErrors: true }, "error", at(1, "23:30"))).toBe(false);
    expect(isQuiet({ ...night, ringErrors: true }, "info", at(1, "23:30"))).toBe(true);
    expect(isQuiet({ ...night, enabled: false }, "info", at(1, "23:30"))).toBe(false);
  });

  it("handles a daytime window and refuses bad times", () => {
    const day = parseQuietHours({ enabled: true, from: "13:00", to: "14:00", days: [0] });
    expect(isQuiet(day, "info", at(0, "13:30"))).toBe(true);
    expect(isQuiet(day, "info", at(0, "14:30"))).toBe(false);
    expect(parseQuietHours({ from: "25:00" }).from).toBe("23:00");
  });
});
