import { describe, expect, it, vi } from "vitest";

describe("notification emitter", () => {
  it("shares its subscribers between separate copies of the module", async () => {
    vi.resetModules();
    const routeCopy = await import("@/lib/server/modules/notifications/emitter");
    vi.resetModules();
    const backgroundCopy = await import("@/lib/server/modules/notifications/emitter");
    expect(backgroundCopy).not.toBe(routeCopy);

    const listener = vi.fn();
    const unsubscribe = routeCopy.subscribeToNotifications(listener);
    backgroundCopy.emitNotificationReadAll();
    expect(listener).toHaveBeenCalledWith({ type: "notification.read-all" });

    unsubscribe();
    backgroundCopy.emitNotificationReadAll();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
