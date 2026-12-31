import { beforeEach, describe, expect, it, vi } from "vitest";

const { cancel, auth } = vi.hoisted(() => ({ cancel: vi.fn(), auth: vi.fn() }));
vi.mock("@/lib/server/modules/ha/service", () => ({ cancelUnusedHaInvitation: cancel }));
vi.mock("@/lib/server/modules/auth/api", () => ({ requireElevatedSession: auth }));
import { DELETE } from "../route";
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
