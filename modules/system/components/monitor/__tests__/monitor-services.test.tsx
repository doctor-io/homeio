/* @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { HostService, HostServiceDetail, HostServicesSnapshot } from "@/lib/shared/contracts/system-services";
import { MonitorServices } from "@/modules/system/components/monitor/monitor-services";
import { ElevationProvider } from "@/modules/auth/elevation/elevation-provider";

const cups: HostService = { unit: "cups.service", description: "Print service", loadState: "loaded", activeState: "active", subState: "running", startup: "enabled", management: "permitted" };
const ssh: HostService = { ...cups, unit: "ssh.service", description: "SSH service", management: "read-only" };
const failed: HostService = { ...cups, unit: "example-sync.service", description: "Example", activeState: "failed", subState: "failed", startup: "disabled", management: "read-only" };
const snapshot: HostServicesSnapshot = { status: "available", reason: null, checkedAt: "2026-12-28T00:00:00Z", services: [cups, ssh, failed] };
function show(data = snapshot) {
  let elevated = false;
  const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
    if (input.endsWith("/action")) {
      if (!elevated) return Response.json({ code: "elevation_required", error: "Password required" }, { status: 403 });
      return Response.json({ data: { accepted: true } });
    }
    if (input.endsWith("/auth/elevate")) {
      elevated = true;
      return Response.json({ data: { accepted: true } });
    }
    if (input.includes("/detail?")) {
      const unit = new URL(input, "http://localhost").searchParams.get("unit");
      const service = data.services.find((row) => row.unit === unit)!;
      const detail: HostServiceDetail = { ...service, mainPid: 1452, activeSince: "2026-12-27T03:00:00Z", allowedActions: service.management === "permitted" ? ["restart", "stop"] : [] };
      return Response.json({ data: detail });
    }
    if (input.includes("/logs?")) return Response.json({ data: { status: "available", limit: 50, entries: [{ timestamp: "2026-12-28T00:00:00Z", message: "Started print service" }] } });
    if (init?.method === "POST") throw Error("Unexpected POST");
    return Response.json({ data });
  });
  vi.stubGlobal("fetch", fetcher);
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><ElevationProvider><MonitorServices /></ElevationProvider></QueryClientProvider>);
  return fetcher;
}
afterEach(() => vi.unstubAllGlobals());

it("shows list counts, filters states and searches by description", async () => {
  show();
  await screen.findByRole("button", { name: /cups.service/ });
  expect(screen.getByRole("button", { name: "All · 3" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Failed · 1" }));
  expect(screen.getByRole("button", { name: /example-sync.service/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /cups.service/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "All · 3" }));
  fireEvent.change(screen.getByLabelText("Filter services"), { target: { value: "print" } });
  expect(screen.getByRole("button", { name: /cups.service/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /ssh.service/ })).toBeNull();
});
it("only reads logs on request and does not expose controls for protected services", async () => {
  const fetcher = show();
  fireEvent.click(await screen.findByRole("button", { name: /ssh.service/ }));
  expect(await screen.findByText(/Read-only, so Homeio/)).toBeTruthy();
  const selected = screen.getByRole("complementary", { name: "Selected service" });
  expect(within(selected).queryByRole("button", { name: "Restart" })).toBeNull();
  expect(fetcher.mock.calls.some(([url]) => url.includes("/logs?"))).toBe(false);
  fireEvent.click(within(selected).getByRole("button", { name: "View logs" }));
  expect(await screen.findByText(/Started print service/)).toBeTruthy();
  expect(fetcher.mock.calls.some(([url]) => url.includes("/logs?unit=ssh.service"))).toBe(true);
});
it("requires explicit confirmation before sending a service action", async () => {
  const fetcher = show();
  fireEvent.click(await screen.findByRole("button", { name: /cups.service/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Restart" }));
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  expect(fetcher.mock.calls.some(([url]) => url.endsWith("/action"))).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(fetcher.mock.calls.some(([url]) => url.endsWith("/action"))).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Restart" }));
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Restart" }));
  await waitFor(() => expect(fetcher.mock.calls.filter(([url]) => url.endsWith("/action"))).toHaveLength(1));
  expect(fetcher.mock.calls.find(([url]) => url.endsWith("/action"))?.[1]?.body).toBe(JSON.stringify({ unit: "cups.service", action: "restart", confirmed: true }));
  expect(await screen.findByLabelText("Password")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "test-password" } });
  // Submit the existing password prompt, then the original action retries once.
  const passwordForm = screen.getByLabelText("Password").closest("form");
  if (passwordForm) fireEvent.submit(passwordForm);
  else fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  await waitFor(() => expect(fetcher.mock.calls.filter(([url]) => url.endsWith("/action"))).toHaveLength(2));
  expect(await screen.findByText("cups restarted.")).toBeTruthy();
});
it("displays an explicit unavailable state rather than false zero counts", async () => {
  show({ ...snapshot, status: "unavailable", reason: "container", services: [] });
  expect(await screen.findByText(/runs in a container/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "All" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Restart|Stop/ })).toBeNull();
});
it("opens on the service that failed", async () => {
  show();
  expect(await screen.findByRole("heading", { name: "example-sync" })).toBeTruthy();
});
