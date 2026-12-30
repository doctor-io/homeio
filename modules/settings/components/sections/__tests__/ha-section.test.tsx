/* @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createTestQueryClient, createWrapper } from "@/test/query-client-wrapper";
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
  expect((screen.getByRole("button", { name: "Fail over…" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Sync now" }) as HTMLButtonElement).disabled).toBe(true);
});
