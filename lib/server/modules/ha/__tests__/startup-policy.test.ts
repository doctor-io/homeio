import { describe, expect, it } from "vitest";
import { restartFenceAction } from "../startup-policy";

describe("Docker restart-policy fencing disposition", () => {
  it("fences standby, quarantined, unverified and mismatched enrolled nodes", () => {
    for (const reason of ["standby", "quarantined", "ownership-required",
      "enrollment-mismatch", "operation-in-progress", "missing-or-invalid"]) {
      expect(restartFenceAction({
        enrolled: true, sharedWrites: false, reason,
      })).toBe("fence");
    }
  });

  it("restores only on a verified primary, never for standalone or fresh nodes", () => {
    expect(restartFenceAction({
      enrolled: true, sharedWrites: true, reason: "primary-verified",
    })).toBe("restore");
    expect(restartFenceAction({
      enrolled: false, sharedWrites: true, reason: "standalone",
    })).toBe("none");
    expect(restartFenceAction({
      enrolled: false, sharedWrites: false, reason: "missing-or-invalid",
    })).toBe("none");
    // A shared-writes claim without primary verification never restores.
    expect(restartFenceAction({
      enrolled: true, sharedWrites: true, reason: "standby",
    })).toBe("fence");
  });
});
