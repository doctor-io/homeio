import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/server/modules/apps/repository", () => ({ listInstalledAppsFromDb: vi.fn() }));
import type { InstalledApp } from "@/lib/shared/contracts/apps";
import type { DockerContainer } from "@/lib/server/modules/docker/stats";
import { createAvailabilityHistory, observeStack, sampleAppAvailability } from "../availability-history";

const minute = 60_000;
const app: InstalledApp = {
  id: "demo", name: "Demo", stackName: "demo", composePath: "/stacks/demo/docker-compose.yml",
  status: "unknown", updatedAt: "2026-10-01T00:00:00Z",
};
const container: DockerContainer = {
  Id: "1", Names: ["/demo"], State: "running", Status: "Up 2 hours (healthy)",
  Labels: { "com.docker.compose.project": app.stackName, "com.docker.compose.project.config_files": app.composePath },
};
describe("observed stack availability", () => {
  it("counts healthy running, unhealthy, stopped, and a clean one-shot container", () => {
    expect(observeStack(app, [container])).toBe("running");
    expect(observeStack(app, [{ ...container, Status: "Up 2 hours (unhealthy)" }])).toBe("unavailable");
    expect(observeStack(app, [])).toBe("unavailable");
    expect(observeStack(app, [container, { ...container, State: "exited", Status: "Exited (0)" }])).toBe("running");
    expect(observeStack(app, [container, { ...container, State: "exited", Status: "Exited (1)" }])).toBe("unavailable");
  });
  it("does not count similarly named projects with other Compose files", () => {
    expect(observeStack(app, [{ ...container, Labels: { "com.docker.compose.project": app.stackName, "com.docker.compose.project.config_files": "/outside/demo.yml" } }])).toBe("unknown");
  });
  it("records one point per minute and expires points outside 24 hours", () => {
    const history = createAvailabilityHistory();
    history.record(new Map([["demo", "running"]]), minute);
    history.record(new Map([["demo", "unavailable"]]), minute + 1);
    history.record(new Map([["demo", "running"]]), 2 * minute);
    history.record(new Map([["demo", "unknown"]]), 3 * minute);
    expect(history.get("demo", 3 * minute)).toMatchObject({ runningSamples: 1, unavailableSamples: 1, unknownSamples: 1 });
    expect(history.get("demo", 1441 * minute)).toMatchObject({ runningSamples: 1, unavailableSamples: 0, unknownSamples: 1 });
    expect(history.get("demo", 1443 * minute)).toEqual({ runningSamples: 0, unavailableSamples: 0, unknownSamples: 0, lastSampleAt: null });
  });
  it("bounds the number of tracked apps", () => {
    const history = createAvailabilityHistory();
    for (let i = 0; i <= 200; i++) history.record(new Map([[String(i), "running"]]), minute);
    expect(history.get("0", minute).runningSamples).toBe(0);
    expect(history.get("200", minute).runningSamples).toBe(1);
  });
  it("treats a Docker failure as unknown and a DB failure as missing", async () => {
    const history = createAvailabilityHistory();
    await sampleAppAvailability(async () => [app], async () => { throw new Error("offline"); }, history, () => minute);
    expect(history.get("demo", minute)).toMatchObject({ unknownSamples: 1, unavailableSamples: 0 });
    await expect(sampleAppAvailability(async () => { throw new Error("db down"); }, async () => [], history, () => 2 * minute)).rejects.toThrow("db down");
    expect(history.get("demo", 2 * minute)).toMatchObject({ unknownSamples: 1, unavailableSamples: 0 });
  });
});
