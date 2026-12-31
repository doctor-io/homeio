import { beforeEach, describe, expect, it, vi } from "vitest";

const { setIntervalMock, auth } = vi.hoisted(() => ({
  setIntervalMock: vi.fn(), auth: vi.fn(),
}));
vi.mock("@/lib/server/modules/ha/service", () => ({
  setHaReplicationInterval: setIntervalMock,
}));
vi.mock("@/lib/server/modules/auth/api", () => ({ requireElevatedSession: auth }));
import { POST } from "../route";
import { HaActionError } from "@/lib/server/modules/ha/action-error";

function request(body: unknown) {
  return new Request("http://localhost/api/v1/settings/ha/interval", {
    method: "POST", body: JSON.stringify(body),
  });
}

describe("HA interval route", () => {
  beforeEach(() => { vi.clearAllMocks(); auth.mockResolvedValue({}); });

  it("saves a custom interval", async () => {
    setIntervalMock.mockResolvedValue({
      replicationIntervalMinutes: 7, nextCopyAtMs: 123,
      message: "Automatic copying saved: every 7 minutes on both computers.",
    });
    const response = await POST(request({ replicationIntervalMinutes: 7 }));
    expect(response.status).toBe(200);
    expect(setIntervalMock).toHaveBeenCalledWith(7);
  });

  it("returns the plain validation error with its field", async () => {
    setIntervalMock.mockRejectedValue(new HaActionError(
      "Some backup-computer settings need fixing.",
      [{ field: "replicationIntervalMinutes",
        message: "Enter a whole number from 1 to 60 minutes, or choose Off." }],
    ));
    const response = await POST(request({ replicationIntervalMinutes: 61 }));
    expect(response.status).toBe(400);
    const body = await response.json() as {
      error: string; fields: { field: string; message: string }[];
    };
    expect(body.fields[0].message).toContain("1 to 60");
  });
});
