import { expect, it, vi } from "vitest";
import type { NotificationRecord } from "@/lib/shared/contracts/notifications";

it("reaches an open page from another copy of the module, as a background job does", async () => {
  const route = await import("@/lib/server/modules/notifications/emitter");
  vi.resetModules();
  const job = await import("@/lib/server/modules/notifications/emitter");
  expect(job).not.toBe(route);
  const seen = vi.fn();
  const stop = route.subscribeToNotifications(seen);
  job.emitNotification({ id: "1" } as NotificationRecord);
  stop();
  job.emitNotification({ id: "2" } as NotificationRecord);
  expect(seen).toHaveBeenCalledTimes(1);
});
