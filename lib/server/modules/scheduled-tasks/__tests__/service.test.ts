import { beforeEach, describe, expect, it, vi } from "vitest";

const { rows, sets, backup } = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], sets: [] as Record<string, unknown>[], backup: vi.fn() }));

vi.mock("@/lib/server/db/drizzle", () => {
  const result = () => Object.assign(Promise.resolve(rows), { limit: async () => rows });
  return {
    db: {
      select: () => ({ from: () => ({ where: result, orderBy: async () => rows }) }),
      update: () => ({ set: (values: Record<string, unknown>) => ({ where: async () => void sets.push(values) }) }),
    },
  };
});
vi.mock("@/lib/server/modules/system/backup-service", () => ({ runSystemBackupNow: backup }));
vi.mock("@/lib/server/modules/notifications/service", () => ({ createNotification: vi.fn(async () => undefined) }));
vi.mock("@/lib/server/modules/apps/stacks-repository", () => ({}));
vi.mock("@/lib/server/modules/docker/compose-runner", () => ({}));

import { refreshNextRuns, runScheduledTask } from "@/lib/server/modules/scheduled-tasks/service";
import { createScheduledTaskSchema } from "@/lib/shared/contracts/scheduled-tasks";

const task = (cronExpression: string, nextRunAt: Date | null) => ({
  id: "t1", label: "Backup", taskType: "backup", taskConfig: { type: "backup" }, cronExpression, enabled: true, nextRunAt, createdAt: new Date(),
});

describe("scheduled tasks", () => {
  beforeEach(() => {
    rows.length = 0;
    sets.length = 0;
    backup.mockReset();
  });

  it("does not start a task again while it is still running", async () => {
    rows.push(task("0 3 * * *", new Date(0)));
    let finish = () => {};
    backup.mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)));

    const first = runScheduledTask("t1");
    await vi.waitFor(() => expect(backup).toHaveBeenCalledTimes(1));
    await runScheduledTask("t1");
    expect(backup).toHaveBeenCalledTimes(1);

    // Already moved on, so a task that reboots the server is not due again at the next start.
    expect((sets[0]!.nextRunAt as Date).getTime()).toBeGreaterThan(Date.now());

    finish();
    await first;
    const again = runScheduledTask("t1");
    await vi.waitFor(() => expect(backup).toHaveBeenCalledTimes(2));
    finish();
    await again;
  });

  it("brings forward runs saved by the version that misread ranges and steps", async () => {
    rows.push(task("*/15 * * * *", null));
    await refreshNextRuns();
    expect((sets[0]!.nextRunAt as Date).getTime()).toBeLessThanOrEqual(Date.now() + 15 * 60_000);
  });

  it("leaves a run that is due or on time as it is", async () => {
    rows.push(task("0 3 * * *", new Date(Date.now() - 60_000)));
    await refreshNextRuns();
    expect(sets).toEqual([]);
  });

  it("refuses a schedule it would not follow", () => {
    const input = (cronExpression: string) => createScheduledTaskSchema.safeParse({ label: "x", taskType: "backup", taskConfig: { type: "backup" }, cronExpression }).success;
    expect(input("*/15 1-5 * * *")).toBe(true);
    expect(input("0 3 31 2 *")).toBe(false);
    expect(input("5-1 * * * *")).toBe(false);
  });
});
