import { describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/node-postgres";

vi.unmock("@/lib/server/modules/notifications/service");
vi.mock("@/lib/server/modules/notifications/webhooks", () => ({ dispatchWebhooks: vi.fn() }));
vi.mock("@/lib/server/modules/notifications/email", () => ({ dispatchEmail: vi.fn() }));
const mocks = vi.hoisted(() => ({
  limit: vi.fn(async () => []),
  insert: vi.fn(),
  where: vi.fn(async () => []),
  offset: vi.fn(),
}));
vi.mock("@/lib/server/db/drizzle", () => ({
  db: {
    select: () => ({ from: () => ({ orderBy: () => ({ limit: mocks.limit, offset: mocks.offset }) }) }),
    insert: mocks.insert,
    delete: () => ({ where: mocks.where }),
  },
}));
import { notifications } from "@/lib/server/db/schema";
import { createNotification, listNotificationHistory, listNotifications } from "../service";

describe("notification history retention", () => {
  it("keeps the recent API at 50 and history at 500", async () => {
    await listNotifications();
    expect(mocks.limit).toHaveBeenLastCalledWith(50);
    await listNotificationHistory();
    expect(mocks.limit).toHaveBeenLastCalledWith(500);
  });

  it("prunes using one database statement after a notification is created", async () => {
    mocks.insert.mockReturnValue({ values: () => ({ returning: async () => [{ id: "test", title: "Done", body: "", kind: "info", category: "other", read: false, createdAt: new Date() }] }) });
    mocks.offset.mockReturnValue(drizzle.mock().select({ id: notifications.id }).from(notifications).offset(500));
    await createNotification({ title: "Done", body: "" });
    expect(mocks.offset).toHaveBeenCalledWith(500);
    expect(mocks.where).toHaveBeenCalledTimes(1);
    const sql = new PgDialect().sqlToQuery(mocks.where.mock.calls[0]![0] as never);
    expect(sql.sql).toContain("in (select");
    expect(sql.params).toContain(500);
  });
});
