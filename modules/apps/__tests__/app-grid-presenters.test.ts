import { describe, expect, it } from "vitest";
import {
  getAppVisualState,
  type AppItem,
} from "@/modules/apps/components/app-grid-presenters";

function appWith(
  status: AppItem["status"],
  condition?: AppItem["condition"],
): AppItem {
  return {
    id: "demo",
    name: "Demo",
    icon: () => null,
    logoUrl: null,
    color: "text-white",
    bgColor: "bg-black",
    status,
    category: "Other",
    webUiPort: null,
    webUiUrl: null,
    containerName: null,
    updateAvailable: false,
    condition,
  };
}

describe("getAppVisualState", () => {
  it("shows a stopped app as dimmed, with no alarm, no glyph and no motion", () => {
    const state = getAppVisualState(appWith("stopped"));

    const classes = [state.ringClass, state.imageClass, state.badgeClass, state.badgeIconClass].join(" ");

    expect(classes).not.toMatch(/status-red/);
    expect(classes).not.toMatch(/animate-/);
    expect(state.badgeIcon).toBeNull();
    expect(state.imageClass).toMatch(/grayscale/);
    expect(state.title).toBe("Stopped");
  });

  it("keeps paused calm — deliberate, so a pause glyph and no alert colour", () => {
    const state = getAppVisualState(appWith("paused"));

    expect(state.badgeIcon).not.toBeNull();
    expect([state.ringClass, state.badgeClass].join(" ")).not.toMatch(/status-red|status-amber/);
    expect(state.badgeIconClass).not.toMatch(/animate-/);
    expect(state.title).toBe("Paused");
  });

  it("keeps degraded amber but does not animate it", () => {
    const state = getAppVisualState(appWith("partial"));

    // Degraded warrants attention, so the colour stays.
    expect(state.badgeClass).toMatch(/status-amber/);
    expect(state.badgeIconClass).not.toMatch(/animate-/);
  });

  it("carries the marker separately from its animation", () => {
    // The glyph is the status marker; the spin is decoration, applied through
    // badgeIconClass only. Turning animations off must not remove the marker.
    for (const status of ["updating", "partial", "paused"] as const) {
      const state = getAppVisualState(appWith(status));
      expect(state.badgeIcon).not.toBeNull();
      expect(state.badgeClass).not.toMatch(/animate-/);
    }
  });

  it("reports a crash in red, with its exit code", () => {
    const state = getAppVisualState(appWith("stopped", { condition: "crashed", exitCode: 1 }));

    expect(state.badgeClass).toMatch(/status-red/);
    expect(state.title).toBe("Crashed (exit 1)");
  });

  it("does not let a stale running condition override an optimistic stop", () => {
    const state = getAppVisualState(appWith("stopped", { condition: "running", exitCode: null }));

    expect(state.title).toBe("Stopped");
    expect(state.imageClass).toMatch(/grayscale/);
  });

  it("leaves a running app unmarked", () => {
    const state = getAppVisualState(appWith("running"));

    expect(state.imageClass).toBe("");
    expect(state.badgeIcon).toBeNull();
    expect(state.title).toBe("Running");
  });
});
