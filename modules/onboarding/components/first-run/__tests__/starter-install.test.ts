import { describe, expect, it } from "vitest";
import { starterInstall } from "@/modules/onboarding/components/first-run/first-run-model";

const op = (status: string, currentStep: string, progressPercent: number) => ({ status, currentStep, progressPercent });

describe("starterInstall", () => {
  it("reads a queued operation as waiting its turn", () => {
    expect(starterInstall(null)).toMatchObject({ state: "waiting", percent: 0 });
    expect(starterInstall(op("queued", "queued", 0))).toMatchObject({ state: "waiting", status: "Waiting its turn" });
  });

  it("shows how much of the images is downloaded", () => {
    expect(starterInstall(op("running", "pull-images", 47.5))).toMatchObject({ state: "running", status: "Downloading · 50%", percent: 48 });
    expect(starterInstall(op("running", "health-check", 95))).toMatchObject({ status: "Starting up" });
    expect(starterInstall(op("running", "render", 3))).toMatchObject({ status: "Preparing" });
  });

  it("ends as installed or failed", () => {
    expect(starterInstall(op("success", "done", 100))).toMatchObject({ state: "done", percent: 100 });
    expect(starterInstall(op("error", "failed", 100))).toMatchObject({ state: "failed" });
  });
});

describe("remoteAppHost", () => {
  it("builds the app address the way the server does", async () => {
    const { remoteAppHost } = await import("@/modules/onboarding/components/first-run/first-run-model");
    expect(remoteAppHost("home-assistant", "ahmed.homeio.me")).toBe("home-assistant.ahmed.homeio.me");
    expect(remoteAppHost("AdGuard_Home!", "ahmed.homeio.me")).toBe("adguard-home.ahmed.homeio.me");
  });
});
