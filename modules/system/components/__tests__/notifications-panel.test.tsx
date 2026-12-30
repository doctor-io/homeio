/* @vitest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
const history = [
  { id: "1", title: "Backup complete", body: "Saved", category: "maintenance", kind: "success", read: true, createdAt: "2026-10-01T00:00:00Z" },
  { id: "2", title: "App restarted", body: "Web server", category: "apps", kind: "info", read: true, createdAt: "2026-10-02T00:00:00Z" },
];
vi.mock("@/modules/system/hooks/useNotifications", () => ({
  useNotifications: () => ({ notifications: [], unreadCount: 0, markAllRead: vi.fn(), clearAll: vi.fn() }),
  useNotificationHistory: (enabled: boolean) => ({ data: enabled ? history : undefined, isPending: false, isError: false }),
}));
import { NotificationsPanel } from "../notifications-panel";

describe("notification history", () => {
  it("filters persisted events by category and text", () => {
    render(<NotificationsPanel />);
    expect(screen.queryByText("Backup complete")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "history" }));
    expect(screen.getByText("Backup complete")).toBeTruthy();
    expect(screen.getByText("App restarted")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "apps" } });
    expect(screen.queryByText("Backup complete")).toBeNull();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search history" }), { target: { value: "not found" } });
    expect(screen.getByText("No matching events")).toBeTruthy();
  });
});
