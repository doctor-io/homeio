/* @vitest-environment jsdom */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createTestQueryClient, createWrapper } from "@/test/query-client-wrapper";
import { ElevationProvider } from "@/modules/auth/elevation/elevation-provider";
import {
  HaSection,
  describeHaLogEntry,
  filterHaLogEntries,
  joinCodeEndpointHost,
} from "@/modules/settings/components/sections/ha-section";
import type { HaAuditLog, HaStatus } from "@/lib/shared/contracts/ha";

afterEach(() => vi.unstubAllGlobals());

const NODE = "11111111-1111-4111-8111-111111111111";
const PEER = "33333333-3333-4333-8333-333333333333";
const CLUSTER = "22222222-2222-4222-8222-222222222222";

function status(patch: Partial<HaStatus> = {}): HaStatus {
  return {
    enabled: true,
    configured: true,
    role: "standby",
    sharedWrites: false,
    reason: "standby",
    nodeId: NODE,
    clusterId: CLUSTER,
    generation: 2,
    primaryNodeId: PEER,
    members: [NODE, PEER],
    operation: null,
    automaticFailover: "disabled-no-fencing",
    checkedAt: "2026-12-30T00:00:00.000Z",
    ...patch,
  };
}

/** Status + config reads, plus a record of every POST the section makes. */
function stubApi(
  haStatus: HaStatus,
  config: unknown = null,
  logs: HaAuditLog = { enabled: true, events: [], lost: 0 },
) {
  const posts: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      const path = String(url);
      if (init?.method === "POST") {
        posts.push({ url: path, body: init.body ? JSON.parse(init.body) : undefined });
        return Response.json({ data: haStatus });
      }
      if (path.includes("/logs")) return Response.json({ data: logs });
      if (path.includes("/config")) return Response.json({ data: { config, defaults: null } });
      return Response.json({ data: haStatus });
    }),
  );
  return posts;
}

function renderSection() {
  render(<HaSection />, { wrapper: createWrapper(createTestQueryClient()) });
}

it("shows backup-computer role and disabled copying/switching without setup", async () => {
  stubApi(status());
  renderSection();
  expect(await screen.findByRole("heading", { name: "Backup computer" })).toBeTruthy();
  expect(screen.getByText(/never switches by itself/i)).toBeTruthy();
  expect(screen.getByText(/joining alone does not approve the backup computer/i)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Switch to backup computer…" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Copy latest data now" }) as HTMLButtonElement).disabled).toBe(true);
  // Plain-language reason the controls are off, not just a grey button.
  expect(screen.getByText(/Copying and switching run from the main computer/i)).toBeTruthy();
  // The contract has no last-sync timestamp; the UI says so instead of faking one.
  expect(screen.getByText("Not reported by this build")).toBeTruthy();
});

it("guides a standalone node through create-or-join as step 1", async () => {
  stubApi(
    status({
      role: "standalone",
      reason: "standalone",
      nodeId: NODE,
      clusterId: null,
      generation: null,
      primaryNodeId: null,
      members: [],
    }),
  );
  renderSection();
  expect(await screen.findByRole("heading", { name: "Not paired yet" })).toBeTruthy();
  const stepper = screen.getByRole("list", { name: /setup progress/i });
  expect(stepper.querySelector('[aria-current="step"]')?.textContent).toContain("Create or join");
  expect(screen.getByRole("button", { name: "Make this the main computer" })).toBeTruthy();
  const join = screen.getByRole("button", { name: "Join as backup computer" }) as HTMLButtonElement;
  expect(join.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText(/Paste a join code/i), {
    target: { value: "  some-code  " },
  });
  expect(join.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText(/Main computer's IP address/i), {
    target: { value: "192.168.1.10" },
  });
  expect(join.disabled).toBe(false);
});

it("fills the main computer IP from a pasted join code, typed IP wins", async () => {
  const code = "homeio-ha-v1." + Buffer.from(
    JSON.stringify({ endpoint: { host: "192.168.1.10", port: 47821 } }),
    "utf8",
  ).toString("base64url");
  expect(joinCodeEndpointHost(code)).toBe("192.168.1.10");
  expect(joinCodeEndpointHost("some-code")).toBeNull();
  expect(joinCodeEndpointHost("homeio-ha-v1.!!!")).toBeNull();
  stubApi(status({
    role: "standalone", reason: "standalone", clusterId: null,
    generation: null, primaryNodeId: null, members: [],
  }));
  renderSection();
  expect(await screen.findByRole("heading", { name: "Not paired yet" })).toBeTruthy();
  const ip = screen.getByLabelText(/Main computer's IP address/i) as HTMLInputElement;
  fireEvent.change(screen.getByLabelText(/Paste a join code/i), {
    target: { value: code },
  });
  expect(ip.value).toBe("192.168.1.10");
  expect((screen.getByRole("button", { name: "Join as backup computer" }) as HTMLButtonElement).disabled).toBe(false);
});

it("explains how to enable HA when it is off, with step 1 blocked", async () => {
  stubApi(
    status({
      enabled: false,
      configured: false,
      role: "standalone",
      reason: "standalone",
      nodeId: null,
      clusterId: null,
      generation: null,
      primaryNodeId: null,
      members: [],
    }),
  );
  renderSection();
  expect(await screen.findByRole("heading", { name: "Single computer" })).toBeTruthy();
  expect(screen.getByText("HOMEIO_HA_ENABLED=true")).toBeTruthy();
  expect(screen.getByText("Needs setup")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Copy latest data now" }) as HTMLButtonElement).disabled).toBe(true);
});

it("keeps expert text and plan code behind disclosures", async () => {
  stubApi(status({ role: "primary", sharedWrites: true, reason: "primary-verified", primaryNodeId: NODE }));
  renderSection();
  expect(await screen.findByRole("heading", { name: "Main computer" })).toBeTruthy();
  const digest = screen.getByLabelText(/Expert plan code/i);
  expect(digest.closest("details")?.open).toBe(false);
  const transfer = screen.getByLabelText(/Paste text from the other computer/i);
  expect(transfer.closest("details")?.open).toBe(false);
  // Still reachable: opening the disclosure exposes the admission actions.
  const summary = screen.getByText(/Expert — approval details/i);
  fireEvent.click(summary);
  expect(transfer.closest("details")?.open).toBe(true);
  expect(screen.getByRole("button", { name: /Approve backup computer/i })).toBeTruthy();
});

it("asks for confirmation, with consequences, before switching", async () => {
  const posts = stubApi(
    status({ role: "primary", sharedWrites: true, reason: "primary-verified", primaryNodeId: NODE }),
    { peerEndpoint: { host: "192.168.1.11", port: 47821 } },
  );
  renderSection();
  const failOver = await screen.findByRole("button", { name: "Switch to backup computer…" });
  await waitFor(() => expect((failOver as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(failOver);
  expect(await screen.findByRole("alertdialog")).toBeTruthy();
  expect(screen.getByText(/paused for safety until the latest data is copied back/i)).toBeTruthy();
  expect(posts).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Switch now" }));
  await waitFor(() =>
    expect(posts).toContainEqual({
      url: "/api/v1/settings/ha/switchover",
      body: { kind: "switchover" },
    }),
  );
});

it("shows plain staged progress while switching runs", async () => {
  stubApi(
    status({
      role: "primary",
      sharedWrites: false,
      reason: "operation-in-progress",
      primaryNodeId: NODE,
      operation: { kind: "switchover", stage: "checkpointed", targetNodeId: PEER },
    }),
    { peerEndpoint: { host: "192.168.1.11", port: 47821 } },
  );
  renderSection();
  expect(await screen.findByRole("progressbar")).toBeTruthy();
  expect(screen.getAllByText(/Switching to backup computer · Latest data copied/i).length).toBeGreaterThan(0);
  expect(screen.getByText(/Switching is already running/i)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Copy latest data now" }) as HTMLButtonElement).disabled).toBe(true);
});


it("prompts for password and retries making this main only after elevation", async () => {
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
  fireEvent.click(await screen.findByRole("button", { name: "Make this the main computer" }));
  await screen.findByRole("dialog");
  expect(attempts).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(created).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Make this the main computer" }));
  fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "test-only-input" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  expect(await screen.findByRole("heading", { name: "Main computer" })).toBeTruthy();
  expect(attempts).toBe(3);
});


it("shows a joined backup computer after reload and prevents another join", async () => {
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
  expect(await screen.findByText("Joined — waiting for approval")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Join as backup computer" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Make this the main computer" })).toBeNull();
});


it("offers Allow automated setup on a joined backup computer without permission", async () => {
  const posts = stubApi(status({
    role: "standalone", reason: "missing-or-invalid", clusterId: null, generation: null,
    primaryNodeId: null, members: [], enrollment: { status: "claimed", autoSetup: false },
  }));
  renderSection();
  const allow = await screen.findByRole("button", { name: "Allow automated setup" }) as HTMLButtonElement;
  expect(allow.disabled).toBe(false);
  expect(screen.getByText(/joined without allowing automatic setup/i)).toBeTruthy();
  // No primary-only pending-peer check (and no generic error banner) here.
  expect(screen.queryByRole("button", { name: "Show waiting computer" })).toBeNull();
  expect(screen.getByText(/This check runs on the main computer only/i)).toBeTruthy();
  expect(screen.queryByText(/not available in the current state/i)).toBeNull();
  fireEvent.click(allow);
  await waitFor(() =>
    expect(posts).toContainEqual({ url: "/api/v1/settings/ha/setup-consent", body: {} }),
  );
});

it("shows automatic setup as allowed on a backup computer, with no grant button", async () => {
  stubApi(status({
    role: "standalone", reason: "missing-or-invalid", clusterId: null, generation: null,
    primaryNodeId: null, members: [], enrollment: { status: "claimed", autoSetup: true },
  }));
  renderSection();
  expect(await screen.findByText(/Automatic setup is allowed on this computer/i)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Allow automated setup" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Show waiting computer" })).toBeNull();
});

it("lets the main computer recover permission by entering the backup IP", async () => {
  const posts: { url: string; body: unknown }[] = [];
  const primary = status({
    role: "primary", sharedWrites: true, reason: "primary-verified", primaryNodeId: NODE,
    members: [NODE], generation: 1,
    enrollment: { status: "pending", nodeId: PEER, certificatePin: "a".repeat(64), autoSetup: false },
  });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    const path = String(url);
    if (init?.method === "POST") {
      posts.push({ url: path, body: init.body ? JSON.parse(init.body) : undefined });
      if (path.includes("/setup-auto")) {
        return Response.json({ data: { allowed: true, generation: 2, peerNodeId: PEER } });
      }
      return Response.json({ data: primary });
    }
    if (path.includes("/logs")) return Response.json({ data: { enabled: true, events: [], lost: 0 } });
    if (path.includes("/config")) return Response.json({ data: { config: null, defaults: null } });
    if (path.includes("/hardware")) return Response.json({ data: { ok: true, items: [] } });
    return Response.json({ data: primary });
  }));
  renderSection();
  expect(await screen.findByText(/joined without allowing automatic setup/i)).toBeTruthy();
  const approve = screen.getByRole("button", {
    name: "Approve & finish setup automatically",
  }) as HTMLButtonElement;
  // Disabled only until the standby IP is entered — not a dead end.
  expect(approve.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText(/Backup computer's IP address/i), {
    target: { value: "192.168.1.11" },
  });
  expect(approve.disabled).toBe(false);
  fireEvent.click(approve);
  await waitFor(() =>
    expect(posts).toContainEqual({
      url: "/api/v1/settings/ha/setup-auto",
      body: { peerHost: "192.168.1.11", peerPort: undefined },
    }),
  );
});

it("enables Approve immediately when the backup computer already allowed setup", async () => {
  stubApi(status({
    role: "primary", sharedWrites: true, reason: "primary-verified", primaryNodeId: NODE,
    members: [NODE], generation: 1,
    enrollment: { status: "pending", nodeId: PEER, certificatePin: "a".repeat(64), autoSetup: true, setupPort: 47821 },
  }));
  renderSection();
  const approve = await screen.findByRole("button", {
    name: "Approve & finish setup automatically",
  }) as HTMLButtonElement;
  expect(approve.disabled).toBe(false);
  // Standby address stays visible/editable even after consent so a subnet
  // change since pairing can be corrected before Approve & finish.
  expect(screen.getByLabelText(/Backup computer's IP address/i)).toBeTruthy();
  expect(screen.getByText(/Confirm the backup computer's current IP address/i)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Show waiting computer" })).toBeTruthy();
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
  const host = await screen.findByLabelText("This computer's address for the backup computer");
  fireEvent.change(host, { target: { value: "172.20.0.4" } });
  expect((screen.getByRole("button", { name: "Create join code" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Cancel invitation" }));
  await waitFor(() => expect((screen.getByRole("button", { name: "Create join code" }) as HTMLButtonElement).disabled).toBe(false));
  expect(cancellations).toBe(1);
});

const LOG_EVENTS: HaAuditLog = {
  enabled: true,
  lost: 2,
  events: [
    { sequence: 5, timestampMs: 1798682000000, code: "handoff", result: "succeeded", generation: 4, peerId: PEER },
    { sequence: 4, timestampMs: 1798681900000, code: "replication", result: "failed", reason: "plan-mismatch", generation: 2, bytes: 313860 },
    { sequence: 3, timestampMs: 1798681800000, code: "admission", result: "succeeded", generation: 2 },
  ],
};

it("shows the logs menu in plain language with filter and search", async () => {
  stubApi(status(), null, LOG_EVENTS);
  renderSection();
  expect(await screen.findByRole("heading", { name: "Logs" })).toBeTruthy();
  expect(await screen.findByText(/Switching computers finished/)).toBeTruthy();
  expect(screen.getByText(/Copying latest data failed — the saved copy setup \(folders\) differs/)).toBeTruthy();
  expect(screen.getByText(/reason: plan-mismatch/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Switch" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Setup" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Download diagnostics" })).toBeTruthy();
  expect(screen.getByText(/refreshes itself every 10 seconds/)).toBeTruthy();
  expect(screen.getByText(/Approval finished/)).toBeTruthy();
  expect(screen.getByText(/2 older events rotated out/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Problems" }));
  expect(screen.queryByText(/Switching computers finished/)).toBeNull();
  expect(screen.getByText(/Copying latest data failed/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "All" }));
  fireEvent.change(screen.getByLabelText("Search logs"), { target: { value: "approval" } });
  expect(screen.getByText(/Approval finished/)).toBeTruthy();
  expect(screen.queryByText(/Switching computers finished/)).toBeNull();
});

it("shows a busy notice instead of an error when the HA log is busy", async () => {
  stubApi(status(), null, {
    enabled: true, events: [], lost: 0,
    notice: "The activity log is busy right now. Nothing is wrong — refresh in a few seconds.",
  });
  renderSection();
  expect(await screen.findByText(/activity log is busy right now/i)).toBeTruthy();
  expect(screen.queryByText(/Could not read the activity log/i)).toBeNull();
});

it("shows an empty logs state before any HA activity", async () => {
  stubApi(status({ role: "standalone", reason: "standalone", members: [], clusterId: null, generation: null, primaryNodeId: null }));
  renderSection();
  expect(await screen.findByText(/No activity yet/)).toBeTruthy();
});

it("log descriptions never render unsanitized extra fields", () => {
  const dirty = {
    sequence: 1, timestampMs: 0, code: "replication", result: "failed",
    reason: "io", path: "/var/lib/homeio/ha", token: "join-secret",
  } as never;
  const text = describeHaLogEntry(dirty);
  expect(text).toContain("storage problem");
  expect(text).not.toContain("/var/lib");
  expect(text).not.toContain("join-secret");
  expect(filterHaLogEntries(LOG_EVENTS.events, "failover", "")).toHaveLength(1);
  expect(filterHaLogEntries(LOG_EVENTS.events, "sync", "")).toHaveLength(1);
  expect(filterHaLogEntries(LOG_EVENTS.events, "admission", "setup version 2")).toHaveLength(1);
});

/** The API's field-error shape: { error, fields: [{ field, message }], code }. */
function fieldError(error: string, fields: { field: string; message: string }[]) {
  return Response.json({ error, fields, code: "ha_field_error" }, { status: 400 });
}

/** Inline means: flagged invalid, and its description carries the message. */
function expectInlineError(input: HTMLElement, message: string) {
  expect(input.getAttribute("aria-invalid")).toBe("true");
  const describedBy = input.getAttribute("aria-describedby");
  expect(describedBy).toBeTruthy();
  const text = (describedBy ?? "")
    .split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
  expect(text).toContain(message);
}

function expectNoInlineError(input: HTMLElement) {
  expect(input.getAttribute("aria-invalid")).not.toBe("true");
}

it("shows setup-auto field errors inline and in a summary, preserving them across other actions", async () => {
  let setupAutoFails = true;
  const primary = status({
    role: "primary", sharedWrites: true, reason: "primary-verified", primaryNodeId: NODE,
    members: [NODE], generation: 1,
    enrollment: { status: "pending", nodeId: PEER, certificatePin: "a".repeat(64), autoSetup: false },
  });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { method?: string }) => {
    const path = String(url);
    if (init?.method === "POST" && path.includes("/setup-auto")) {
      return setupAutoFails
        ? fieldError("That backup computer IP address cannot be used.", [
            { field: "peerHost", message: "Enter the backup computer's private LAN or Tailscale IP address." },
          ])
        : Response.json({ data: { allowed: true, generation: 2, peerNodeId: PEER } });
    }
    if (init?.method === "POST") return Response.json({ data: {} });
    if (path.includes("/logs")) return Response.json({ data: { enabled: true, events: [], lost: 0 } });
    if (path.includes("/config")) return Response.json({ data: { config: null, defaults: null } });
    if (path.includes("/hardware")) return Response.json({ data: { ok: true, items: [] } });
    return Response.json({ data: primary });
  }));
  renderSection();
  const standbyIp = await screen.findByLabelText(/Backup computer's IP address/i);
  fireEvent.change(standbyIp, { target: { value: "8.8.8.8" } });
  fireEvent.click(screen.getByRole("button", { name: "Approve & finish setup automatically" }));

  const summary = await screen.findByTestId("ha-field-error-summary");
  expect(summary.textContent).toContain("That backup computer IP address cannot be used.");
  expect(summary.textContent).toContain("Backup computer's IP address");
  expect(summary.textContent).toContain("Enter the backup computer's private LAN or Tailscale IP address.");
  expectInlineError(standbyIp, "Enter the backup computer's private LAN or Tailscale IP address.");

  // An unrelated action succeeding must not wipe the still-unfixed field error.
  fireEvent.click(screen.getByRole("button", { name: "Run checks" }));
  expect(await screen.findByText(/Checks finished/)).toBeTruthy();
  expect(screen.getByTestId("ha-field-error-summary").textContent).toContain(
    "Enter the backup computer's private LAN or Tailscale IP address.",
  );
  expectInlineError(standbyIp, "Enter the backup computer's private LAN or Tailscale IP address.");

  // Editing the flagged input clears its error (and the summary with it).
  fireEvent.change(standbyIp, { target: { value: "192.168.1.11" } });
  expect(screen.queryByTestId("ha-field-error-summary")).toBeNull();
  expectNoInlineError(standbyIp);

  // Fail again, then succeed without editing: success clears the error.
  fireEvent.click(screen.getByRole("button", { name: "Approve & finish setup automatically" }));
  expect(await screen.findByTestId("ha-field-error-summary")).toBeTruthy();
  setupAutoFails = false;
  fireEvent.click(screen.getByRole("button", { name: "Approve & finish setup automatically" }));
  expect((await screen.findAllByText(/Setup finished automatically/)).length).toBeGreaterThan(0);
  expect(screen.getByTestId("ha-toast")).toBeTruthy();
  expect(screen.queryByTestId("ha-field-error-summary")).toBeNull();
  expectNoInlineError(standbyIp);
});

it("shows every setup field error inline, including expert plan code and unknown fields", async () => {
  let configFails = true;
  const primary = status({
    role: "primary", sharedWrites: true, reason: "primary-verified", primaryNodeId: NODE,
    members: [NODE, PEER],
  });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { method?: string }) => {
    const path = String(url);
    if (init?.method === "POST" && path.includes("/ha/config")) {
      return configFails
        ? fieldError("Some backup-computer settings need fixing.", [
            { field: "peerEndpoint", message: "Other computer address must be a private LAN/Tailscale IP address with a port." },
            { field: "peerNodeId", message: "Other computer ID must be the other computer's ID." },
            { field: "filesRoot", message: "Files folder must be a full path on this computer." },
            { field: "planDigest", message: "Expert plan code is missing or not valid." },
            { field: "mysteryField", message: "Something else needs fixing." },
          ])
        : Response.json({ data: {
            listenerStarted: false, restartRequired: true,
            message: "Setup saved, but Homeio could not restart its backup-computer connection automatically. Restart Homeio now before Approve (Docker: docker compose restart).",
          } });
    }
    if (init?.method === "POST") return Response.json({ data: {} });
    if (path.includes("/logs")) return Response.json({ data: { enabled: true, events: [], lost: 0 } });
    if (path.includes("/config")) return Response.json({ data: { config: null, defaults: null } });
    if (path.includes("/hardware")) return Response.json({ data: { ok: true, items: [] } });
    return Response.json({ data: primary });
  }));
  renderSection();
  fireEvent.click(await screen.findByRole("button", { name: "Save setup" }));

  const summary = await screen.findByTestId("ha-field-error-summary");
  for (const message of [
    "Other computer address must be a private LAN/Tailscale IP address with a port.",
    "Other computer ID must be the other computer's ID.",
    "Files folder must be a full path on this computer.",
    "Expert plan code is missing or not valid.",
    // An unrecognised field is summarised, never silently dropped.
    "Something else needs fixing.",
  ]) {
    expect(summary.textContent).toContain(message);
  }
  expect(summary.textContent).toContain("mysteryField");

  expectInlineError(
    screen.getByLabelText(/Other computer LAN\/Tailscale address/i),
    "Other computer address must be a private LAN/Tailscale IP address with a port.",
  );
  expectInlineError(
    screen.getByLabelText(/^Other computer port$/i),
    "Other computer address must be a private LAN/Tailscale IP address with a port.",
  );
  const peerNodeId = screen.getByLabelText(/Other computer ID/i);
  expectInlineError(peerNodeId, "Other computer ID must be the other computer's ID.");
  expectInlineError(
    screen.getByLabelText(/Files folder on this computer/i),
    "Files folder must be a full path on this computer.",
  );
  // The digest lives behind Advanced: a field error there opens it, or the
  // inline message would be hidden inside a closed disclosure.
  const planDigest = screen.getByLabelText(/Expert plan code/i);
  expect(planDigest.closest("details")?.open).toBe(true);
  expectInlineError(planDigest, "Expert plan code is missing or not valid.");

  // Editing one flagged field clears only that field's error.
  fireEvent.change(peerNodeId, { target: { value: PEER } });
  expectNoInlineError(peerNodeId);
  const remaining = screen.getByTestId("ha-field-error-summary");
  expect(remaining.textContent).not.toContain("Other computer ID must be the other computer's ID.");
  expect(remaining.textContent).toContain("Files folder must be a full path on this computer.");

  // A successful save clears the rest.
  configFails = false;
  fireEvent.click(screen.getByRole("button", { name: "Save setup" }));
  expect((await screen.findAllByText(/Setup saved on this computer/)).length).toBeGreaterThan(0);
  expect(await screen.findByText(/Restart required before Approve/)).toBeTruthy();
  expect(screen.getAllByText(/docker compose restart/).length).toBeGreaterThan(0);
  expect(screen.queryByTestId("ha-field-error-summary")).toBeNull();
  expectNoInlineError(screen.getByLabelText(/Files folder on this computer/i));
});

it("shows join field errors by the IP, the code and the computer check", async () => {
  const standalone = status({
    role: "standalone", reason: "standalone", clusterId: null, generation: null,
    primaryNodeId: null, members: [],
  });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { method?: string }) => {
    const path = String(url);
    if (init?.method === "POST" && path.includes("/ha/join")) {
      return fieldError("That IP address cannot be used for the backup computer.", [
        { field: "peerHost", message: "Enter the main computer's private LAN or Tailscale IP address." },
        { field: "code", message: "That join code is not valid any more." },
        { field: "cpu", message: "Add CPU cores before joining." },
      ]);
    }
    if (init?.method === "POST") return Response.json({ data: {} });
    if (path.includes("/logs")) return Response.json({ data: { enabled: true, events: [], lost: 0 } });
    if (path.includes("/config")) return Response.json({ data: { config: null, defaults: null } });
    if (path.includes("/hardware")) {
      return Response.json({
        data: {
          ok: true,
          items: [{ id: "cpu", label: "CPU cores", ok: true, required: "2", actual: "4" }],
        },
      });
    }
    return Response.json({ data: standalone });
  }));
  renderSection();
  const peerIp = await screen.findByLabelText(/Main computer's IP address/i);
  fireEvent.change(peerIp, { target: { value: "8.8.8.8" } });
  const joinCode = screen.getByLabelText(/Paste a join code/i);
  fireEvent.change(joinCode, { target: { value: "some-code" } });
  fireEvent.click(screen.getByRole("button", { name: "Join as backup computer" }));

  const summary = await screen.findByTestId("ha-field-error-summary");
  expect(summary.textContent).toContain("Enter the main computer's private LAN or Tailscale IP address.");
  expect(summary.textContent).toContain("That join code is not valid any more.");
  expect(summary.textContent).toContain("Add CPU cores before joining.");
  expectInlineError(peerIp, "Enter the main computer's private LAN or Tailscale IP address.");
  expectInlineError(joinCode, "That join code is not valid any more.");
  expect(screen.getByTestId("ha-hardware-field-errors").textContent).toContain(
    "Add CPU cores before joining.",
  );

  // Fixing the IP clears only its error; the code/hardware errors remain.
  fireEvent.change(peerIp, { target: { value: "192.168.1.10" } });
  expectNoInlineError(peerIp);
  const remaining = screen.getByTestId("ha-field-error-summary");
  expect(remaining.textContent).not.toContain("private LAN or Tailscale IP address");
  expect(remaining.textContent).toContain("That join code is not valid any more.");
  expect(remaining.textContent).toContain("Add CPU cores before joining.");
});

it("shows the join-code host field error by this computer's address", async () => {
  const primary = status({
    role: "primary", sharedWrites: true, reason: "primary-verified", primaryNodeId: NODE,
    members: [NODE], generation: 1,
  });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { method?: string }) => {
    const path = String(url);
    if (init?.method === "POST" && path.includes("/join-code")) {
      return fieldError("This computer's backup-computer address cannot be used.", [
        { field: "host", message: "Enter this computer's own private LAN/Tailscale IP address." },
      ]);
    }
    if (init?.method === "POST") return Response.json({ data: {} });
    if (path.includes("/logs")) return Response.json({ data: { enabled: true, events: [], lost: 0 } });
    if (path.includes("/config")) return Response.json({ data: { config: null, defaults: null } });
    if (path.includes("/hardware")) return Response.json({ data: { ok: true, items: [] } });
    return Response.json({ data: primary });
  }));
  renderSection();
  const host = await screen.findByLabelText(/This computer's address for the backup computer/i);
  fireEvent.change(host, { target: { value: "8.8.8.8" } });
  fireEvent.click(screen.getByRole("button", { name: "Create join code" }));

  const summary = await screen.findByTestId("ha-field-error-summary");
  expect(summary.textContent).toContain("Enter this computer's own private LAN/Tailscale IP address.");
  expectInlineError(host, "Enter this computer's own private LAN/Tailscale IP address.");

  fireEvent.change(host, { target: { value: "192.168.1.10" } });
  expect(screen.queryByTestId("ha-field-error-summary")).toBeNull();
  expectNoInlineError(host);
});

it("shows live copy progress with percent, speed, ETA and both computers", async () => {
  stubApi(status({
    role: "primary", sharedWrites: true, reason: "primary-verified",
    primaryNodeId: NODE,
    copyProgress: {
      active: true, stage: "copying", direction: "sending", percent: 42,
      bytesTransferred: 42_000_000, bytesTotal: 100_000_000,
      filesTransferred: 84, filesTotal: 200,
      speedBytesPerSecond: 10_000_000, etaSeconds: 6,
      currentLabel: "app data folder",
      startedAtMs: Date.now() - 5000, updatedAtMs: Date.now(), message: null,
    },
    peerCopyProgress: {
      active: true, stage: "copying", direction: "receiving", percent: 40,
      bytesTransferred: 40_000_000, bytesTotal: 100_000_000,
      filesTransferred: 80, filesTotal: 200,
      speedBytesPerSecond: 9_000_000, etaSeconds: 7,
      currentLabel: "app data folder",
      startedAtMs: Date.now() - 5000, updatedAtMs: Date.now(), message: null,
    },
  }), { peerNodeId: PEER });
  renderSection();
  const card = await screen.findByTestId("ha-copy-progress");
  expect(card.textContent).toContain("42%");
  expect(card.textContent).toContain("Preparing");
  expect(card.textContent).toContain("Copying");
  expect(card.textContent).toContain("Checking");
  expect(card.textContent).toContain("Done");
  expect(card.textContent).toContain("84 of 200 files");
  expect(card.textContent).toContain("app data folder");
  expect(card.textContent).toContain("Main computer (this one)");
  expect(card.textContent).toContain("Other computer");
  expect(screen.getByRole("progressbar", { name: "Copy progress" })
    .getAttribute("aria-valuenow")).toBe("42");
});

it("shows indeterminate progress honestly when the total is unknown", async () => {
  stubApi(status({
    role: "primary", sharedWrites: true, reason: "primary-verified",
    primaryNodeId: NODE,
    copyProgress: {
      active: true, stage: "preparing", direction: "sending", percent: null,
      bytesTransferred: 0, bytesTotal: null,
      filesTransferred: 12, filesTotal: null,
      speedBytesPerSecond: null, etaSeconds: null,
      currentLabel: "files folder",
      startedAtMs: Date.now(), updatedAtMs: Date.now(), message: null,
    },
    peerCopyProgress: null,
  }), { peerNodeId: PEER });
  renderSection();
  const card = await screen.findByTestId("ha-copy-progress");
  expect(card.textContent).toContain("Working…");
  expect(card.textContent).toContain("total not known yet");
  expect(screen.getByRole("progressbar", { name: "Copy progress" })
    .getAttribute("aria-valuenow")).toBeNull();
});
