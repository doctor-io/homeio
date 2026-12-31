import { describe, expect, it } from "vitest";
import { assessHardware, HA_MIN_SPEC } from "../hardware-check";

const atSpec = {
  cpuCores: HA_MIN_SPEC.cpuCores,
  ramBytes: HA_MIN_SPEC.ramBytes,
  freeBytes: HA_MIN_SPEC.freeBytes,
  freeInodes: HA_MIN_SPEC.freeInodes,
  architecture: "x64",
  platform: "linux",
  dockerApi: "1.45",
  caseSensitiveFs: true,
};

describe("HA minimum-spec gate", () => {
  it("passes at exactly the minimum spec", () => {
    const result = assessHardware(atSpec);
    expect(result.ok).toBe(true);
    expect(result.items.every((item) => item.ok)).toBe(true);
  });

  it("blocks below spec with per-item required vs actual and fixes", () => {
    const result = assessHardware({
      ...atSpec,
      cpuCores: 1,
      ramBytes: 512 * 1024 ** 2,
      freeBytes: 100 * 1024 ** 2,
      dockerApi: null,
      caseSensitiveFs: false,
    });
    expect(result.ok).toBe(false);
    const failed = result.items.filter((item) => !item.ok).map((item) => item.id);
    expect(failed).toEqual(expect.arrayContaining(["cpu", "ram", "storage", "docker", "filesystem"]));
    for (const item of result.items.filter((i) => !i.ok)) {
      expect(item.required.length).toBeGreaterThan(0);
      expect(item.actual.length).toBeGreaterThan(0);
      expect(item.fix?.length).toBeGreaterThan(0);
    }
    expect(result.items.find((i) => i.id === "docker")?.fix).toMatch(/control its own Docker/);
  });

  it("requires room for the main computer data when known", () => {
    const result = assessHardware({ ...atSpec, workloadBytes: 10 * 1024 ** 3 });
    expect(result.ok).toBe(false);
    expect(result.items.find((i) => i.id === "storage")?.ok).toBe(false);
  });
});
