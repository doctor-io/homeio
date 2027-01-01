import { describe, expect, it } from "vitest";
import { installedAppsPollInterval } from "@/modules/apps/hooks/useInstalledApps";
import type { InstalledApp } from "@/lib/shared/contracts/apps";

const old = "2026-01-01T00:00:00.000Z";
const app = (patch: Partial<InstalledApp>) => ({ status: "running", updatedAt: old, condition: null, ...patch }) as InstalledApp;

describe("installedAppsPollInterval", () => {
  it("polls fast while an app is still starting, even though it counts as running", () => {
    expect(installedAppsPollInterval([app({ condition: { condition: "starting", exitCode: null } })])).toBe(5_000);
  });

  it("keeps a slow poll when everything is settled", () => {
    expect(installedAppsPollInterval([app({}), app({ status: "stopped" })])).toBe(30_000);
  });

  it("keeps a slow poll with no apps, so a backup-computer copy can bring apps here", () => {
    expect(installedAppsPollInterval([])).toBe(30_000);
    expect(installedAppsPollInterval(undefined)).toBe(30_000);
  });
});
