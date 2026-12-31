import { beforeEach, describe, expect, it, vi } from "vitest";

const { cancel, issue, pending, auth } = vi.hoisted(() => ({
  cancel: vi.fn(), issue: vi.fn(), pending: vi.fn(), auth: vi.fn(),
}));
vi.mock("@/lib/server/modules/ha/service", () => ({
  cancelUnusedHaInvitation: cancel, issueHaJoinCode: issue, pendingHaPeer: pending,
}));
vi.mock("@/lib/server/modules/auth/api", () => ({ requireElevatedSession: auth }));
import { DELETE, GET } from "../route";
import { HaActionError } from "@/lib/server/modules/ha/action-error";
import { ClusterStateError } from "@/lib/server/modules/ha/state";
import { randomUUID } from "node:crypto";

describe("HA invitation cancellation", () => {
  beforeEach(() => { vi.clearAllMocks(); auth.mockResolvedValue({}); });

  it("requires elevation and passes the exact invitation ID", async () => {
    const invitationId = randomUUID();
    const request = () => new Request("http://localhost/api/v1/settings/ha/join-code", {
      method: "DELETE", body: JSON.stringify({ invitationId }),
    });
    auth.mockResolvedValueOnce({ response: new Response(null, { status: 403 }) });
    expect((await DELETE(request())).status).toBe(403);
    expect(cancel).not.toHaveBeenCalled();
    expect((await DELETE(request())).status).toBe(200);
    expect(cancel).toHaveBeenCalledWith(invitationId);
  });
});

describe("waiting-computer check errors", () => {
  beforeEach(() => { vi.clearAllMocks(); auth.mockResolvedValue({}); });

  it("explains the main-computer-only waiting state on the backup computer", async () => {
    pending.mockRejectedValue(new HaActionError(
      "This check runs on the main computer only. This computer has joined and is waiting for approval. Nothing is wrong here. Open Backup computer settings on the main computer, step 2, and approve there.",
      [], 409,
    ));
    const response = await GET(new Request("http://localhost/api/v1/settings/ha/join-code"));
    expect(response.status).toBe(409);
    const body = await response.json() as { error: string; code: string; operation: string };
    expect(body.error).toMatch(/main computer only/);
    expect(body.error).toMatch(/waiting for approval/);
    expect(body.error).not.toMatch(/not available in the current state/);
    expect(body.operation).toBe("settings.ha.join-code.pending");
  });

  it("names the operation, reason and next step for a state conflict", async () => {
    pending.mockRejectedValue(new ClusterStateError("conflict"));
    const response = await GET(new Request("http://localhost/api/v1/settings/ha/join-code"));
    expect(response.status).toBe(409);
    const body = await response.json() as { error: string; code: string; operation: string };
    expect(body.error).toMatch(/^Checking for the waiting computer stopped because a backup-computer safety check failed/);
    expect(body.error).toMatch(/\[reason: route\.test\.ts:\d+\]/);
    expect(body.error).toMatch(/both computers are on/);
    expect(body.code).toBe("ha_conflict");
    expect(body.operation).toBe("settings.ha.join-code.pending");
  });
});
