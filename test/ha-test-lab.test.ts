import { readFileSync } from "node:fs";
import { load } from "js-yaml";
import { expect, it } from "vitest";

it("keeps the disposable HA lab isolated from host workloads and data", () => {
  const compose = load(readFileSync("compose.ha-test.yml", "utf8")) as {
    name: string;
    services: Record<string, { ports?: string[]; volumes: string[]; environment: Record<string, string> }>;
    volumes: Record<string, unknown>;
  };
  expect(compose.name).toBe("homeio-ha-test");
  const names = Object.keys(compose.services);
  expect(names.sort()).toEqual(["primary", "primary-db", "standby", "standby-db"]);
  for (const [name, service] of Object.entries(compose.services)) {
    for (const volume of service.volumes) {
      const [source] = volume.split(":");
      expect(Object.hasOwn(compose.volumes, source)).toBe(true);
      expect(source.startsWith(name.replace(/-db$/, "") + "-")).toBe(true);
    }
    for (const port of service.ports ?? []) expect(port.startsWith("127.0.0.1:")).toBe(true);
  }
  expect(compose.services.primary.environment.HOMEIO_HA_STATE_DIR).toBe("/ha");
  expect(compose.services.standby.environment.HOMEIO_HA_STATE_DIR).toBe("/ha");
  expect(compose.services["primary-db"].environment.POSTGRES_PASSWORD).toContain("HA_PRIMARY_PASSWORD");
  expect(compose.services["standby-db"].environment.POSTGRES_PASSWORD).toContain("HA_STANDBY_PASSWORD");
});

it("does not remove volumes on stop and explicitly chooses build, pull or reuse", () => {
  const script = readFileSync("scripts/ha-test-lab.sh", "utf8");
  expect(script).toContain("docker buildx build --load");
  expect(script).toContain("dc pull");
  expect(script).toContain("docker image inspect");
  expect(script).not.toMatch(/down[^\n]*(--volumes|-v\b)/);
  expect(script).toContain("umask 077");
  expect(script).toContain("up -d --wait");
});
