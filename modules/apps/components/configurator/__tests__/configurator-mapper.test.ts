import { describe, expect, it } from "vitest";
import yaml from "js-yaml";
import {
  classicStateToCompose,
  composeToClassicState,
  withReadOnly,
} from "@/modules/apps/components/configurator/configurator-mapper";

const COMPOSE = `services:
  app:
    image: vaultwarden/server:1.32.0
    mem_limit: 512m
    volumes:
      - /DATA/AppData/vw:/data
      - /DATA/Media:/media:ro,z
`;

const seed = { title: "Vaultwarden", iconUrl: "" };
const service = (draft: string) => (yaml.load(draft) as { services: { app: Record<string, unknown> } }).services.app;

describe("configurator mapper", () => {
  it("keeps folder options and the memory limit through the form", () => {
    const state = composeToClassicState({ composeDraft: COMPOSE, seed });
    expect(state.memoryLimit).toBe("512m");
    expect(state.volumes.map((row) => row.mode)).toEqual([undefined, "ro,z"]);

    const unchanged = service(classicStateToCompose(state, COMPOSE));
    expect(unchanged.volumes).toEqual(["/DATA/AppData/vw:/data", "/DATA/Media:/media:ro,z"]);
    expect(unchanged.mem_limit).toBe("512m");

    const edited = service(
      classicStateToCompose(
        {
          ...state,
          memoryLimit: "",
          volumes: state.volumes.map((row, index) => (index === 0 ? { ...row, mode: withReadOnly(row.mode, true) } : row)),
        },
        COMPOSE,
      ),
    );
    expect(edited.volumes).toEqual(["/DATA/AppData/vw:/data:ro", "/DATA/Media:/media:ro,z"]);
    expect(edited.mem_limit).toBeUndefined();
  });

  it("writes the limit where deploy.resources already keeps it", () => {
    const draft = `services:\n  app:\n    image: x\n    deploy:\n      resources:\n        limits:\n          memory: 1g\n`;
    const state = composeToClassicState({ composeDraft: draft, seed });
    expect(state.memoryLimit).toBe("1g");
    const next = service(classicStateToCompose({ ...state, memoryLimit: "2g" }, draft));
    expect(next.deploy).toEqual({ resources: { limits: { memory: "2g" } } });
    expect(next.mem_limit).toBeUndefined();
  });

  it("switches read-only without touching other options", () => {
    expect(withReadOnly("rw,z", true)).toBe("ro,z");
    expect(withReadOnly("ro,z", false)).toBe("z");
    expect(withReadOnly(undefined, false)).toBe("");
  });
});
