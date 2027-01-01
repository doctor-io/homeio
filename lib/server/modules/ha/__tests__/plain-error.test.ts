import { describe, expect, it } from "vitest";
import { HaActionError } from "../action-error";
import { plainHaError } from "../plain-error";
import { HaExternalDependencyError } from "../preflight-collector";
import { HaRoleError } from "../runtime";
import { ClusterStateError } from "../state";

describe("plain HA errors (exact reason + fix, never generic)", () => {
  it("keeps the backup-computer message exact, with the main computer address", () => {
    const plain = plainHaError(
      new HaRoleError("standby", { role: "standby", peerHost: "172.28.0.5" }),
      "Installing an app",
    );
    expect(plain.status).toBe(409);
    expect(plain.code).toBe("ha_not_primary");
    expect(plain.message).toContain("This is the backup computer");
    expect(plain.message).toContain("main computer (172.28.0.5)");
    expect(plain.message).not.toMatch(/standby|primary|active writer/i);
  });

  it("surfaces the exact app-folder blocker for a sync, not a generic failure", () => {
    const plain = plainHaError(new HaExternalDependencyError([{
      appId: "memos", service: "memos", field: "composePath", kind: "config-file",
      severity: "block",
      reason: "memos's compose file /stacks/memos/docker-compose.yml is outside the " +
        "folders Homeio copies to the backup computer, so the backup computer would not have it.",
    }]), "Copying the latest data");
    expect(plain.status).toBe(409);
    expect(plain.message).toContain("/stacks/memos/docker-compose.yml");
    expect(plain.message).toContain("Copying stopped before anything changed");
    expect(plain.message).not.toContain("HA operation failed");
  });

  it("keeps field errors and plain action messages verbatim", () => {
    const plain = plainHaError(new HaActionError(
      "That address cannot be used.", [{ field: "peerHost", message: "Use a home address." }], 409,
    ), "Approving and finishing setup");
    expect(plain).toMatchObject({
      message: "That address cannot be used.", status: 409,
      fields: [{ field: "peerHost", message: "Use a home address." }],
    });
  });

  it("explains state conflicts and unreachable peers in plain words", () => {
    const conflict = plainHaError(new ClusterStateError("conflict"), "Copying the latest data");
    expect(conflict.message).toMatch(/safety check failed/);
    expect(conflict.message).toMatch(/\[reason: plain-error\.test\.ts:\d+\]/);
    expect(conflict.reason).toMatch(/^plain-error\.test\.ts:\d+$/);
    expect(plainHaError(new ClusterStateError("busy"), "Copying the latest data").message)
      .toMatch(/Wait a few seconds/);
    const refused = Object.assign(new Error("connect ECONNREFUSED 172.28.0.6:47821"),
      { code: "ECONNREFUSED" });
    const plain = plainHaError(refused, "Copying the latest data");
    expect(plain.message).toMatch(/could not reach the other computer/);
    expect(plain.message).not.toContain("ECONNREFUSED");
  });

  it("never leaks raw unknown error text", () => {
    const plain = plainHaError(
      new Error("boom at /secret/path token=abc"), "Copying the latest data",
    );
    expect(plain.status).toBe(500);
    expect(plain.message).toContain("Copying the latest data did not finish");
    expect(plain.message).not.toContain("secret");
    expect(plain.message).not.toContain("HA operation failed");
  });
});
