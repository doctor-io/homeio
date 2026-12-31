import { beforeEach, describe, expect, it, vi } from "vitest";

const { auditLog, auth } = vi.hoisted(() => ({ auditLog: vi.fn(), auth: vi.fn() }));
vi.mock("@/lib/server/modules/ha/service", () => ({ getHaAuditLog: auditLog }));
vi.mock("@/lib/server/modules/auth/api", () => ({ requireApiSession: auth }));
import { GET } from "../route";
import { ClusterStateError } from "@/lib/server/modules/ha/state";

const entry = {
  sequence: 3, timestampMs: 1798681935303, code: "replication",
  result: "failed", reason: "interrupted", generation: 2, bytes: 313860,
};

describe("backup-computer activity logs route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.mockResolvedValue({});
  });

  it("returns the sanitized audit log with no-store caching", async () => {
    auditLog.mockResolvedValue({ enabled: true, events: [entry], lost: 0 });
    const response = await GET(new Request("http://localhost/api/v1/settings/ha/logs"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ data: { enabled: true, events: [entry], lost: 0 } });
  });

  it("returns an empty log when HA is not set up yet", async () => {
    auditLog.mockResolvedValue({ enabled: false, events: [], lost: 0 });
    const response = await GET(new Request("http://localhost/api/v1/settings/ha/logs"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { enabled: false, events: [], lost: 0 } });
  });

  it("requires a session", async () => {
    auth.mockResolvedValue({ response: new Response(null, { status: 401 }) });
    const response = await GET(new Request("http://localhost/api/v1/settings/ha/logs"));
    expect(response.status).toBe(401);
    expect(auditLog).not.toHaveBeenCalled();
  });

  it("serves an empty log with a notice when the record is busy, not an error", async () => {
    auditLog.mockRejectedValue(new ClusterStateError("busy"));
    const response = await GET(new Request("http://localhost/api/v1/settings/ha/logs"));
    expect(response.status).toBe(200);
    const body = await response.json() as { data: { events: unknown[]; notice?: string } };
    expect(body.data.events).toEqual([]);
    expect(body.data.notice).toMatch(/busy right now/);
  });

  it("does not leak internal errors", async () => {
    auditLog.mockRejectedValue(new Error("secret path /var/lib/homeio/ha"));
    const response = await GET(new Request("http://localhost/api/v1/settings/ha/logs"));
    expect(response.status).toBe(500);
    const body = await response.text();
    expect(body).not.toContain("/var/lib");
    expect(JSON.parse(body)).toEqual({ error: "Could not read the activity log. Nothing has been changed. Refresh and try again.", code: "internal_error" });
  });
});
