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

describe("HA pending-peer check errors", () => {
  beforeEach(() => { vi.clearAllMocks(); auth.mockResolvedValue({}); });

  it("explains the primary-only waiting state on the standby, not a generic failure", async () => {
    pending.mockRejectedValue(new HaActionError(
      "Checking the pending peer runs on the active node only. This node is already paired and is waiting for admission — nothing is wrong here. Open HA settings on the active node, step 2, and approve there.",
      [], 409,
    ));
    const response = await GET(new Request("http://localhost/api/v1/settings/ha/join-code"));
    expect(response.status).toBe(409);
    const body = await response.json() as { error: string; code: string; operation: string };
    expect(body.error).toMatch(/active node only/);
    expect(body.error).toMatch(/waiting for admission/);
    expect(body.error).not.toMatch(/not available in the current state/);
    expect(body.operation).toBe("settings.ha.join-code.pending");
  });

  it("names the operation, reason and next step for a state conflict", async () => {
    pending.mockRejectedValue(new ClusterStateError("conflict"));
    const response = await GET(new Request("http://localhost/api/v1/settings/ha/join-code"));
    expect(response.status).toBe(409);
    const body = await response.json() as { error: string; code: string; operation: string };
    expect(body.error).toMatch(/^Checking the pending peer is not available in the current HA state\./);
    expect(body.error).toMatch(/active node/);
    expect(body.code).toBe("ha_conflict");
    expect(body.operation).toBe("settings.ha.join-code.pending");
  });
});
