import { describe, expect, it } from "vitest";
import { appStatusView } from "@/modules/apps/lib/app-status";

describe("appStatusView", () => {
  it("shows a busy operation before the container state", () => {
    expect(
      appStatusView({
        status: "running",
        condition: { condition: "running", exitCode: null },
        activeOperation: { id: "1", action: "update", status: "running", progressPercent: 40, currentStep: null, updatedAt: "" },
      }),
    ).toMatchObject({ tone: "info", label: "Updating…" });
  });

  it("tells a clean stop from a crash", () => {
    expect(appStatusView({ status: "stopped", condition: { condition: "stopped", exitCode: 0 } })).toMatchObject({
      tone: "neutral",
      attention: false,
    });
    expect(appStatusView({ status: "stopped", condition: { condition: "crashed", exitCode: 1 } })).toMatchObject({
      tone: "danger",
      label: "Crashed (1)",
      attention: true,
    });
  });

  it("falls back to the coarse status when there is no condition", () => {
    expect(appStatusView({ status: "running" })).toMatchObject({ tone: "ok", running: true });
    expect(appStatusView({ status: "unknown" })).toMatchObject({ label: "Unknown" });
  });
});
