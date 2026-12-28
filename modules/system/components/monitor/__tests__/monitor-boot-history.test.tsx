/* @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { BootHistorySnapshot } from "@/lib/shared/contracts/system";
import { MonitorBootHistory } from "@/modules/system/components/monitor/monitor-boot-history";

const snapshot: BootHistorySnapshot = {
  status: "available", reason: null, uptimeSeconds: 86400, estimatedBootAt: "2026-12-27T10:00:00Z",
  sessions: [
    { status: "current", firstRecordedAt: "2026-12-27T10:00:00Z", lastRecordedAt: "2026-12-28T10:00:00Z", observedSeconds: 86400 },
    { status: "previous", firstRecordedAt: "2026-12-26T10:00:00Z", lastRecordedAt: "2026-12-27T09:00:00Z", observedSeconds: 82800 },
  ], limit: 30, checkedAt: "2026-12-28T10:00:00Z",
};

function show(data: BootHistorySnapshot = snapshot) {
  const fetcher = vi.fn().mockImplementation(async () => Response.json({ data }));
  vi.stubGlobal("fetch", fetcher);
  const client = new QueryClient();
  const view = render(<QueryClientProvider client={client}><MonitorBootHistory /></QueryClientProvider>);
  return { fetcher, ...view };
}
afterEach(() => vi.unstubAllGlobals());

it("reads retained records, labels the current session, and refreshes on demand", async () => {
  const { fetcher } = show();
  expect(await screen.findByText("Current")).toBeTruthy();
  expect(screen.getByText("Previous")).toBeTruthy();
  expect(screen.getByText("23h 0m")).toBeTruthy();
  expect(screen.getByText(/not exact shutdown times/)).toBeTruthy();
  expect(fetcher).toHaveBeenCalledWith("/api/v1/system/boot-history", expect.objectContaining({ cache: "no-store", signal: expect.any(AbortSignal) }));
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
});
it("labels inaccessible history instead of showing a false zero", async () => {
  show({ ...snapshot, status: "unavailable", reason: "container", sessions: [], estimatedBootAt: null, uptimeSeconds: null });
  expect(await screen.findByText(/unavailable in a container/)).toBeTruthy();
  expect(screen.getByText("No boot sessions to display.")).toBeTruthy();
  expect(screen.getAllByText("—")).toHaveLength(3);
});
it("shows partial history with unverified sessions and unknown durations", async () => {
  show({ ...snapshot, status: "partial", reason: "partial_records", sessions: [{ ...snapshot.sessions[0]!, status: "unknown", observedSeconds: null }] });
  expect(await screen.findByText("Partial history")).toBeTruthy();
  expect(screen.getByText("Unverified")).toBeTruthy();
  expect(screen.getByText("—")).toBeTruthy();
});
it("displays an error, and allows a successful retry", async () => {
  const { fetcher } = show();
  await screen.findByText("Current");
  fetcher.mockResolvedValueOnce(new Response(null, { status: 500 }));
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Showing the last result");
  expect(screen.getByText("Current")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});
