import { describe, expect, it } from "vitest";
import { copyFor, nextStep, upgradeSteps } from "@/modules/onboarding/components/first-run/first-run-model";

describe("upgradeSteps", () => {
  it("asks only what 1.x never had", () => {
    expect(upgradeSteps({ twoFactorOn: false, backupScheduled: false })).toEqual(["remote", "twofactor", "backup"]);
  });

  it("adds the apps step once a trial gave an address", () => {
    expect(upgradeSteps({ remoteDomain: "ahmed.homeio.me", twoFactorOn: false, backupScheduled: false })).toEqual(["remote", "expose", "twofactor", "backup"]);
  });

  it("leaves out two-factor and backups when already set in 1.x", () => {
    const steps = upgradeSteps({ twoFactorOn: true, backupScheduled: true });
    expect(steps).toEqual(["remote"]);
    expect(nextStep("welcome", steps)).toBe("remote");
    expect(nextStep("remote", steps)).toBe("done");
    expect(copyFor("remote", "2.0.0", steps, true).kicker).toBe("Step 1 of 1");
  });
});
