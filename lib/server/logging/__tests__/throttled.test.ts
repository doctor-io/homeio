import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger", () => ({ logServerAction: vi.fn() }));
import { logServerAction } from "../logger";
import { _resetThrottledLogsForTesting, logThrottled } from "../throttled";

afterEach(() => {
  _resetThrottledLogsForTesting();
  vi.clearAllMocks();
});

describe("throttled logging (warn once, then a periodic summary)", () => {
  it("logs the first, holds back repeats, then summarises", () => {
    const input = {
      level: "warn" as const, layer: "service" as const,
      action: "docker.list-containers", status: "error" as const,
      message: "Docker is not reachable",
    };
    expect(logThrottled("docker.list-containers", input, 60_000, 1_000)).toBe(true);
    expect(logThrottled("docker.list-containers", input, 60_000, 2_000)).toBe(false);
    expect(logThrottled("docker.list-containers", input, 60_000, 3_000)).toBe(false);
    expect(logServerAction).toHaveBeenCalledTimes(1);
    expect(logThrottled("docker.list-containers", input, 60_000, 62_000)).toBe(true);
    expect(logServerAction).toHaveBeenCalledTimes(2);
    expect(vi.mocked(logServerAction).mock.calls[1][0].message)
      .toContain("2 repeats held back");
  });

  it("keys are independent", () => {
    const input = {
      level: "warn" as const, layer: "service" as const,
      action: "x", status: "error" as const, message: "m",
    };
    expect(logThrottled("a", input, 60_000, 1_000)).toBe(true);
    expect(logThrottled("b", input, 60_000, 1_000)).toBe(true);
    expect(logServerAction).toHaveBeenCalledTimes(2);
  });
});
