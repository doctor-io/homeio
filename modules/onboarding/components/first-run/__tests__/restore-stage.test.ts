import { describe, expect, it } from "vitest";
import { restoreStage } from "@/modules/onboarding/components/first-run/restore-steps";

describe("restoreStage", () => {
  it("follows the restore script, then the server coming back", () => {
    expect(restoreStage(null, true)).toBe(0);
    expect(restoreStage({ status: "running", step: "rehearsing" }, true)).toBe(0);
    expect(restoreStage({ status: "running", step: "loading-database" }, true)).toBe(1);
    expect(restoreStage({ status: "running", step: "restarting-apps" }, true)).toBe(2);
    expect(restoreStage({ status: "completed", step: "restarting-apps" }, false)).toBe(3);
    expect(restoreStage({ status: "completed", step: "restarting-apps" }, true)).toBe(4);
  });
});
