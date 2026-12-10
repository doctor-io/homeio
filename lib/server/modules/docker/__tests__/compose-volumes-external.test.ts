import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { normalizeComposeStorageBindings } from "@/lib/server/modules/docker/compose-volumes";

describe("normalizeComposeStorageBindings and external volumes", () => {
  it("keeps a volume declared external", () => {
    const compose =
      "services:\n  app:\n    image: x\n    volumes:\n      - portainer_data:/data\nvolumes:\n  portainer_data:\n    external: true\n";
    for (const strategy of ["legacy_named_source", "app_target_path"] as const) {
      const out = normalizeComposeStorageBindings(compose, "/stacks", "/DATA/AppData", {
        appId: "custom-portainer",
        strategy,
      });
      expect(out.composeContent).toContain("- portainer_data:/data");
      expect(out.composeContent).toContain("external: true");
      expect(out.convertedNamedVolumes.has("portainer_data")).toBe(false);
    }
  });

  it("keeps an external volume in long syntax", () => {
    const compose =
      "services:\n  app:\n    image: x\n    volumes:\n      - type: volume\n        source: portainer_data\n        target: /data\nvolumes:\n  portainer_data:\n    external: true\n";
    const out = normalizeComposeStorageBindings(compose, "/stacks", "/DATA/AppData", { appId: "custom-portainer" });
    expect(out.composeContent).toContain("source: portainer_data");
    expect(out.composeContent).toContain("type: volume");
  });

  it("still maps a volume that isn't external", () => {
    const out = normalizeComposeStorageBindings(
      "services:\n  app:\n    image: x\n    volumes:\n      - data:/data\nvolumes:\n  data: {}\n",
      "/stacks",
      "/DATA/AppData",
      { strategy: "legacy_named_source" },
    );
    expect(out.composeContent).toContain("/DATA/AppData/data:/data");
  });
});
