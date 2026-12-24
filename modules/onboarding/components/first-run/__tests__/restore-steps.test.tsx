/* @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestQueryClient, createWrapper } from "@/test/query-client-wrapper";
import { FirstRun } from "@/modules/onboarding/components/first-run/first-run";

const backup = { id: "b1", createdAt: "2026-12-20T03:00:00", appVersion: "2.1.3", hostname: "homeio", sizeBytes: 2_100_000_000, status: "completed" };

const reply = (data: unknown, status = 200) => Response.json(status < 400 ? { data } : data, { status });

async function fakeFetch(input: RequestInfo | URL) {
  const url = String(input);
  if (url === "/api/public/setup/backups") return reply({ availability: { available: true, reason: null }, server: [backup], usb: [] });
  if (url === "/api/public/setup/restore") return reply({ restoreId: "r1" }, 202);
  if (url.startsWith("/api/public/setup/restore-status")) return reply({ restoreId: "r1", status: "running", step: "extracting" });
  return reply({ error: "Not found" }, 404);
}

const next = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

async function openRestore() {
  render(<FirstRun hostname="homeio" version="2.3.0" wallpaper="/images/1.jpg" telemetryNote="" />, { wrapper: createWrapper(createTestQueryClient()) });
  fireEvent.keyDown(window, { key: "a" });
  fireEvent.click(await screen.findByRole("button", { name: /restore/i }));
  await screen.findByRole("heading", { name: "Restore from a backup" });
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
});
afterEach(() => (cleanup(), vi.unstubAllGlobals()));

describe("restoring in the first-run wizard", () => {
  it("goes on to the restoring card once a backup of this server is being restored", async () => {
    await openRestore();
    await screen.findByText("Homeio 2.1.3 · homeio");
    next("Restore this backup");
    expect(await screen.findByRole("heading", { name: "Bringing Homeio back" })).toBeTruthy();
    expect(screen.getByText("Restored files, account and settings")).toBeTruthy();
  });
});
