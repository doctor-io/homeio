import { describe, expect, it } from "vitest";
import { cronFor, describeTaskSchedule, type Schedule } from "@/modules/settings/components/sections/new-task-dialog";

const week: Schedule = { frequency: "week", days: [4, 1], dayOfMonth: 1, time: "04:30", cron: "" };

describe("new scheduled task", () => {
  it("turns the picked days and time into cron", () => {
    expect(cronFor(week)).toBe("30 4 * * 1,4");
    expect(cronFor({ ...week, frequency: "day" })).toBe("30 4 * * *");
    expect(cronFor({ ...week, frequency: "month", dayOfMonth: 15 })).toBe("30 4 15 * *");
    expect(cronFor({ ...week, frequency: "custom", cron: " 0 3 * * 0 " })).toBe("0 3 * * 0");
  });

  it("says it in words, with the next run", () => {
    // Wednesday 1 October 2026, so Thursday comes next.
    const line = describeTaskSchedule(week, new Date(2026, 9, 1, 12, 0));
    expect(line.startsWith("Every Monday and Thursday at 04:30 · next run ")).toBe(true);
    expect(line.endsWith(" · 30 4 * * 1,4")).toBe(true);
  });
});
