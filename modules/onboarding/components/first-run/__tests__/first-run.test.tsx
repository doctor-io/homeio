/* @vitest-environment jsdom */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreAppSummary } from "@/lib/shared/contracts/apps";
import { createTestQueryClient, createWrapper } from "@/test/query-client-wrapper";
import { FirstRun } from "@/modules/onboarding/components/first-run/first-run";
import { pickStarters } from "@/modules/apps/components/store/store-model";
import {
  isValidUsername,
  nextStep,
  passwordChecks,
  previousStep,
  serverStepFor,
  stepForServer,
} from "@/modules/onboarding/components/first-run/first-run-model";

type Call = { url: string; method: string; body: unknown };

let calls: Call[] = [];
let failStep = false;
let canBackUp = true;

function reply(data: unknown, status = 200) {
  return new Response(JSON.stringify(status < 400 ? { data } : { error: data }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A small fake server: what each request the wizard makes would get. */
async function fakeFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = String(input);
  const method = init?.method ?? "GET";
  calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  if (url === "/api/auth/register") return reply({ id: "u1", username: "ahmed" }, 201);
  if (url === "/api/v1/setup/step") return failStep ? reply("Database is down", 500) : reply({ status: "pending" });
  if (url === "/api/v1/setup/complete") return reply({ status: "complete" });
  if (url.startsWith("/api/v1/system/disks")) return reply({ disks: [] });
  if (url === "/api/v1/system/preferences" && method === "GET") return reply({ hostname: "homeio", timezone: "UTC" });
  if (url === "/api/v1/system/preferences") return reply({ hostname: "homeio", timezone: "Europe/Paris" });
  if (url === "/api/v1/system/backups") return reply({
      backupRoot: "/DATA/Backups/homeio",
      backups: [],
      settings: {},
      availability: { runNow: { available: canBackUp, reason: null }, restore: { available: canBackUp, reason: null } },
    });
  if (url === "/api/v1/system/backups/settings") return reply({});
  if (url === "/api/auth/me") return reply({ username: "ahmed", twoFactor: { enabled: false, enrolledAt: null } });
  return reply("Not found", 404);
}

const BASE = { hostname: "homeio", version: "2.0.33", wallpaper: "/images/1.jpg", telemetryNote: "No stats from here." };

function renderFirstRun(props: Partial<Parameters<typeof FirstRun>[0]> = {}) {
  return render(<FirstRun {...BASE} {...props} />, { wrapper: createWrapper(createTestQueryClient()) });
}

function currentCard() {
  return screen.getByRole("heading", { level: 1 }).textContent;
}

beforeEach(() => {
  calls = [];
  failStep = false;
  canBackUp = true;
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
});

describe("first run", () => {
  it("opens on the handwritten Welcome, and any key goes on to the welcome card", () => {
    renderFirstRun();
    expect(screen.getByRole("img", { name: "Welcome" })).toBeTruthy();
    act(() => {
      fireEvent.keyDown(window, { key: "a" });
    });
    expect(currentCard()).toBe("Welcome to Homeio");
    expect(screen.getByText("Set up homeio")).toBeTruthy();
  });

  it("creates the account, then saves step 1 and shows time and storage", async () => {
    renderFirstRun();
    fireEvent.click(screen.getByRole("button", { name: /Welcome to Homeio/ }));
    fireEvent.click(screen.getByRole("button", { name: /Get started/ }));
    expect(currentCard()).toBe("Create your account");

    fireEvent.change(screen.getByLabelText("Your name, shown on the lock screen"), { target: { value: " Ahmed " } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct-horse-1" } });
    const create = screen.getByRole("button", { name: /Create account/ }) as HTMLButtonElement;
    // Twelve characters and a match are needed before the account can be made.
    expect(create.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Type it again"), { target: { value: "correct-horse-1" } });
    expect(create.disabled).toBe(false);
    fireEvent.click(create);

    await waitFor(() => expect(currentCard()).toBe("Time and storage"));
    expect(calls.find((call) => call.url === "/api/auth/register")?.body).toEqual({
      username: "ahmed",
      password: "correct-horse-1",
      confirmPassword: "correct-horse-1",
    });
    expect(calls.find((call) => call.url === "/api/v1/setup/step")?.body).toEqual({ step: 1 });
    expect(screen.getByText("Step 2 of 7 · Time and storage")).toBeTruthy();
  });

  it("sets the clock for real and remembers the answer when leaving time and storage", async () => {
    renderFirstRun({ resume: { status: "pending", step: 1, timezone: null, defaultStorageRoot: null, completedAt: null } });
    expect(currentCard()).toBe("Time and storage");
    fireEvent.change(screen.getByLabelText("Time zone"), { target: { value: "Europe/Paris" } });
    await screen.findByLabelText(/^Folder/);
    fireEvent.change(screen.getByLabelText(/^Folder/), { target: { value: "/mnt/data" } });
    fireEvent.click(screen.getByRole("button", { name: /Continue/ }));

    await waitFor(() => expect(currentCard()).toBe("Reach Homeio from anywhere"));
    expect(calls.find((call) => call.url === "/api/v1/system/preferences" && call.method === "PUT")?.body).toEqual({
      hostname: "homeio",
      timezone: "Europe/Paris",
    });
    expect(calls.find((call) => call.url === "/api/v1/setup/step")?.body).toEqual({
      step: 2,
      timezone: "Europe/Paris",
      defaultStorageRoot: "/mnt/data",
    });
  });

  it("stays on a step the server didn't record, and says why", async () => {
    failStep = true;
    renderFirstRun({ resume: { status: "pending", step: 2, timezone: null, defaultStorageRoot: null, completedAt: null } });
    fireEvent.click(screen.getByRole("button", { name: "Not now, home only" }));
    expect(await screen.findByText("Database is down")).toBeTruthy();
    expect(currentCard()).toBe("Reach Homeio from anywhere");
  });

  it("finishes without a schedule where backups cannot run, as in Docker", async () => {
    canBackUp = false;
    renderFirstRun({ resume: { status: "pending", step: 6, timezone: "Europe/Paris", defaultStorageRoot: null, completedAt: null } });
    await waitFor(() => expect(calls.some((call) => call.url === "/api/v1/system/backups")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: /Finish/ }));

    await waitFor(() => expect(currentCard()).toBe("Homeio is ready"));
    expect(calls.some((call) => call.url === "/api/v1/system/backups/settings")).toBe(false);
    expect(within(screen.getByRole("region", { name: "Homeio is ready" })).getByText("By hand")).toBeTruthy();
  });

  it("finishes with the backup schedule, completes setup and opens the desktop", async () => {
    const onFinished = vi.fn();
    renderFirstRun({ onFinished, resume: { status: "pending", step: 6, timezone: "Europe/Paris", defaultStorageRoot: null, completedAt: null } });
    expect(currentCard()).toBe("Back up Homeio");
    fireEvent.click(screen.getByRole("radio", { name: /Every week/ }));
    fireEvent.click(screen.getByRole("button", { name: /Finish/ }));

    await waitFor(() => expect(currentCard()).toBe("Homeio is ready"));
    expect(calls.find((call) => call.url === "/api/v1/system/backups/settings")?.body).toEqual({
      enabled: true,
      frequency: "weekly",
      dayOfWeek: "sunday",
      time: "03:00",
      retentionCount: 7,
    });
    expect(calls.some((call) => call.url === "/api/v1/setup/complete")).toBe(true);
    const summary = screen.getByRole("region", { name: "Homeio is ready" });
    expect(within(summary).getByText("Europe/Paris")).toBeTruthy();
    expect(within(summary).getByText("Every week, keep 7")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Open my desktop/ }));
    expect(onFinished).toHaveBeenCalled();
  });

  it("never goes back into the account once it exists", () => {
    renderFirstRun({ resume: { status: "pending", step: 1, timezone: null, defaultStorageRoot: null, completedAt: null } });
    expect(screen.queryByRole("button", { name: /Back/ })).toBeNull();
  });
});

describe("first run model", () => {
  it("numbers the steps after the account as the server's 1 to 6", () => {
    expect(serverStepFor("time")).toBe(1);
    expect(serverStepFor("backup")).toBe(6);
    expect(serverStepFor("account")).toBeNull();
    expect(stepForServer(4)).toBe("phone");
    expect(stepForServer(99)).toBe("backup");
  });

  it("walks the track in the canvas order", () => {
    expect(nextStep("intro")).toBe("welcome");
    expect(nextStep("account")).toBe("time");
    expect(nextStep("backup")).toBe("done");
    expect(nextStep("done")).toBeNull();
    expect(previousStep("remote")).toBe("time");
  });

  it("checks names and passwords the way the server will", () => {
    expect(isValidUsername(" Ahmed ")).toBe(true);
    expect(isValidUsername("a b")).toBe(false);
    expect(passwordChecks("short", "short").map((check) => check.ok)).toEqual([false, true, false]);
    expect(passwordChecks("long-enough-pass1", "long-enough-pass1").every((check) => check.ok)).toBe(true);
  });

  it("offers well-known starter apps first", () => {
    const app = (id: string, name: string, status: StoreAppSummary["status"] = "not_installed") =>
      ({ id, name, status, categories: [] }) as unknown as StoreAppSummary;
    const picked = pickStarters(
      [app("openlist", "OpenList"), app("immich", "Immich"), app("jellyfin", "Jellyfin", "installed"), app("nextcloud", "Nextcloud")],
      ["openlist"],
    );
    expect(picked.map((entry) => entry.id)).toEqual(["immich", "nextcloud", "openlist"]);
  });
});
