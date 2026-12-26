import { describe, expect, it } from "vitest";
import { nextCronRun } from "@/lib/shared/cron";

// Tuesday.
const NOON = new Date(2026, 11, 22, 12, 0);

describe("nextCronRun", () => {
  it.each([
    ["*/15 * * * *", new Date(2026, 11, 22, 12, 15)],
    ["5/20 * * * *", new Date(2026, 11, 22, 12, 5)],
    ["0 3 * * 1-5", new Date(2026, 11, 23, 3, 0)],
    ["0 8-18/5 * * *", new Date(2026, 11, 22, 13, 0)],
    ["0 3 * * 7", new Date(2026, 11, 27, 3, 0)],
    ["0 3 * * 0", new Date(2026, 11, 27, 3, 0)],
    ["0 3 1,15 * *", new Date(2027, 0, 1, 3, 0)],
    ["0 3 29 2 *", new Date(2028, 1, 29, 3, 0)],
    ["59 23 31 12 *", new Date(2026, 11, 31, 23, 59)],
  ])("%s", (expression, expected) => {
    expect(nextCronRun(expression, NOON)).toEqual(expected);
  });

  it.each(["*/0 * * * *", "5-1 * * * *", "60 * * * *", "1- * * * *", "-5 * * * *", "1,,2 * * * *", "* * * *", "0 3 31 2 *", "* * * * 8"])(
    "refuses %s",
    (expression) => {
      expect(nextCronRun(expression, NOON)).toBeNull();
    },
  );

  it("always moves forward when the clocks change", () => {
    // Every 5 minutes over a whole year: whatever the time zone, both changes are in it.
    for (let time = Date.UTC(2026, 0, 1); time < Date.UTC(2027, 0, 1); time += 5 * 60_000 + 1000) {
      const next = nextCronRun("*/15 * * * *", new Date(time))!.getTime();
      if (next <= time || next - time > 15 * 60_000) throw new Error(`${new Date(time).toISOString()} gave ${new Date(next).toISOString()}`);
    }
  });
});
