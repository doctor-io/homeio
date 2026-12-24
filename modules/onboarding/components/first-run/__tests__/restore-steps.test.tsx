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
  it("puts the fields of homeio.me in a form, so Enter goes on", async () => {
    copies = [copy(1)];
    await openRestore();
    fireEvent.click(screen.getByRole("radio", { name: "homeio.me" }));
    const inForm = (field: HTMLElement, button: string) => expect(field.closest("form")?.contains(screen.getByRole("button", { name: button }))).toBe(true);
    const email = screen.getByLabelText(/Your homeio.me email/);
    inForm(email, "Email me a code");
    fireEvent.change(email, { target: { value: "ahmed@example.com" } });
    next("Email me a code");
    const code = await screen.findByRole("textbox", { name: "6-digit code" });
    inForm(code, "Verify");
    fireEvent.change(code, { target: { value: "123456" } });
    next("Verify");
    inForm(await screen.findByLabelText("Password you chose for the copy"), "Restore this copy");
  });

  it("goes on to the restoring card once a backup of this server is being restored", async () => {
    await openRestore();
    await screen.findByText("Homeio 2.1.3 · homeio");
    next("Restore this backup");
    expect(await screen.findByRole("heading", { name: "Bringing Homeio back" })).toBeTruthy();
    expect(screen.getByText("Restored files, account and settings")).toBeTruthy();
  });
});
