import { beforeEach, describe, expect, it, vi } from "vitest";

const { sync, auth } = vi.hoisted(() => ({ sync: vi.fn(), auth: vi.fn() }));
vi.mock("@/lib/server/modules/ha/service", () => ({ runHaCopyNow: sync }));
vi.mock("@/lib/server/modules/auth/api", () => ({ requireElevatedSession: auth }));
import { POST } from "../route";
import { HaExternalDependencyError } from "@/lib/server/modules/ha/preflight-collector";
import { ClusterStateError } from "@/lib/server/modules/ha/state";

function request() {
  return new Request("http://localhost/api/v1/settings/ha/sync", {
    method: "POST", body: JSON.stringify({}),
  });
}

describe("HA sync route error surfacing", () => {
  beforeEach(() => { vi.clearAllMocks(); auth.mockResolvedValue({}); });

  it("returns the exact plain blocker (toast shows it verbatim), not a generic failure", async () => {
    sync.mockRejectedValue(new HaExternalDependencyError([{
      appId: "memos", service: "memos", field: "composePath", kind: "config-file",
      severity: "block",
      reason: "memos's compose file /stacks/memos/docker-compose.yml is outside the " +
        "folders Homeio copies to the backup computer, so the backup computer would not have it. " +
        "Move the app into the copied folders, then try again.",
    }]));
    const response = await POST(request());
    expect(response.status).toBe(409);
    const body = await response.json() as { error: string; code: string };
    expect(body.code).toBe("ha_external_dependencies");
    expect(body.error).toContain("memos's compose file /stacks/memos/docker-compose.yml");
    expect(body.error).not.toContain("HA operation failed");
  });

  it("explains a state conflict in plain words with the next step", async () => {
    sync.mockRejectedValue(new ClusterStateError("conflict"));
    const response = await POST(request());
    expect(response.status).toBe(409);
    const body = await response.json() as { error: string; code: string };
    expect(body.code).toBe("ha_conflict");
    expect(body.error).toMatch(/^Copying the latest data stopped because a backup-computer safety check failed/);
    expect(body.error).toMatch(/\[reason: route\.test\.ts:\d+\]/);
    expect(body.error).not.toContain("HA operation failed");
  });
});
