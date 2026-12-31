/* @vitest-environment jsdom */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createTestQueryClient, createWrapper } from "@/test/query-client-wrapper";
import { ElevationProvider } from "@/modules/auth/elevation/elevation-provider";
import { HaSection } from "@/modules/settings/components/sections/ha-section";

afterEach(() => vi.unstubAllGlobals());

it("shows standby role, blocked writers and disabled failover without config", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (String(url).includes("/config")) return Response.json({ data: null });
    return Response.json({ data: {
      enabled: true, configured: true, role: "standby", sharedWrites: false,
      reason: "standby", nodeId: "11111111-1111-4111-8111-111111111111",
      clusterId: "22222222-2222-4222-8222-222222222222", generation: 2,
      primaryNodeId: "33333333-3333-4333-8333-333333333333",
      members: ["11111111-1111-4111-8111-111111111111", "33333333-3333-4333-8333-333333333333"],
      operation: null, automaticFailover: "disabled-no-fencing",
      checkedAt: "2026-12-30T00:00:00.000Z",
    } });
  }));
  render(<HaSection />, { wrapper: createWrapper(createTestQueryClient()) });
  expect(await screen.findByRole("heading", { name: "Standby node" })).toBeTruthy();
  expect(screen.getByText(/missing heartbeat never promotes/i)).toBeTruthy();
  expect(screen.getByText(/failover and failback are unavailable/i)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Fail over…" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Sync now" }) as HTMLButtonElement).disabled).toBe(true);
});


it("prompts for password and retries cluster creation only after elevation", async () => {
  let elevated = false;
  let attempts = 0;
  let created = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/auth/elevate")) {
      elevated = true;
      return Response.json({ data: { expiresAt: "soon" } });
    }
    if (url.endsWith("/ha/cluster")) {
      attempts++;
      if (!elevated) return Response.json({ error: "Confirm password", code: "elevation_required" }, { status: 403 });
      created = true;
      return Response.json({ data: {} });
    }
    if (url.endsWith("/ha/config")) return Response.json({ data: null });
    return Response.json({ data: {
      enabled: true, configured: true, role: created ? "primary" : "standalone",
      sharedWrites: created, reason: created ? "primary-verified" : "missing-or-invalid",
      nodeId: "node", clusterId: created ? "cluster" : null, generation: created ? 1 : null,
      primaryNodeId: created ? "node" : null, members: created ? ["node"] : [],
      operation: null, automaticFailover: "disabled-no-fencing",
    } });
  }));
  render(<ElevationProvider><HaSection /></ElevationProvider>, { wrapper: createWrapper(createTestQueryClient()) });
  fireEvent.click(await screen.findByRole("button", { name: "Create cluster on this node" }));
  await screen.findByRole("dialog");
  expect(attempts).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(created).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Create cluster on this node" }));
  fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "test-only-input" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  expect(await screen.findByRole("heading", { name: "Active node" })).toBeTruthy();
  expect(attempts).toBe(3);
});


it("shows a claimed standby after reload and prevents another join or cluster creation", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.endsWith("/ha/config")) return Response.json({ data: null });
    return Response.json({ data: {
      enabled: true, configured: true, role: "standalone", sharedWrites: false,
      reason: "missing-or-invalid", nodeId: "node", clusterId: null, generation: null,
      primaryNodeId: null, members: [], operation: null, automaticFailover: "disabled-no-fencing",
      enrollment: { status: "claimed" },
    } });
  }));
  render(<HaSection />, { wrapper: createWrapper(createTestQueryClient()) });
  expect(await screen.findByText("Paired — awaiting admission")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Join cluster" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Create cluster on this node" })).toBeNull();
});


it("cancels an unused invitation after refresh and enables a new code", async () => {
  let issued = true;
  let cancellations = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/ha/join-code") && init?.method === "DELETE") {
      expect(JSON.parse(String(init.body))).toEqual({ invitationId: "invitation" });
      issued = false;
      cancellations++;
      return Response.json({ data: { status: "cancelled" } });
    }
    if (url.endsWith("/ha/config")) return Response.json({ data: null });
    return Response.json({ data: {
      enabled: true, configured: true, role: "primary", sharedWrites: true,
      reason: "primary-verified", nodeId: "node", clusterId: "cluster", generation: 1,
      primaryNodeId: "node", members: ["node"], operation: null, automaticFailover: "disabled-no-fencing",
      enrollment: issued ? { status: "issued", invitationId: "invitation", expiresAt: Date.now() + 60_000 } : { status: "none" },
    } });
  }));
  render(<ElevationProvider><HaSection /></ElevationProvider>, { wrapper: createWrapper(createTestQueryClient()) });
  const host = await screen.findByLabelText("LAN/Tailscale address of this node");
  fireEvent.change(host, { target: { value: "172.20.0.4" } });
  expect((screen.getByRole("button", { name: "Create join code" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Cancel invitation" }));
  await waitFor(() => expect((screen.getByRole("button", { name: "Create join code" }) as HTMLButtonElement).disabled).toBe(false));
  expect(cancellations).toBe(1);
});
