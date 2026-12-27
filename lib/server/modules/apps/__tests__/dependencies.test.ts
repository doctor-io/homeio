import { describe, expect, it } from "vitest";
import type { DockerContainer } from "@/lib/server/modules/docker/stats";
import { summarizeDependencies } from "../dependencies";
const stack = { stackName: "demo", composePath: "/stacks/demo/docker-compose.yml" };
const compose = `services:
  web:
    image: example/web
    environment:
      SECRET: sensitive-value
    depends_on:
      db:
        condition: service_healthy
        required: false
    volumes:
      - /private/path:/data
    networks: [internal]
  db:
    image: postgres
    depends_on: [cache]
  cache:
    image: redis
`;
const container = (service: string, Status: string): DockerContainer => ({
  Id: service, Names: [service], State: "running", Status,
  Labels: { "com.docker.compose.project": "demo", "com.docker.compose.project.config_files": stack.composePath, "com.docker.compose.service": service },
});
describe("app dependency overview", () => {
  it("extracts both dependency forms with conditions and reports matching Docker state", () => {
    const result = summarizeDependencies(compose, [container("web", "Up 1 hour"), container("db", "Up 1 hour (unhealthy)")], stack);
    expect(result.services[0]).toEqual({ name: "web", dependencies: [{ service: "db", condition: "service_healthy", optional: true }], networks: ["internal"], mountCount: 1, status: "running" });
    expect(result.services[1]).toMatchObject({ dependencies: [{ service: "cache", condition: null, optional: false }], status: "unhealthy" });
    expect(result.services[2]?.status).toBe("not_created");
    expect(JSON.stringify(result)).not.toContain("sensitive-value");
    expect(JSON.stringify(result)).not.toContain("/private/path");
  });
  it("does not assume a stopped service if Docker is unavailable or ambiguous", () => {
    const wrong = { ...container("web", "Up 1 hour"), Labels: { "com.docker.compose.project": "demo" } };
    for (const input of [null, [wrong]]) {
      const result = summarizeDependencies(compose, input, stack);
      expect(result.runtimeAvailable).toBe(false);
      expect(result.services.every((s) => s.status === "unknown")).toBe(true);
    }
  });
  it("signals unsupported dependency declarations and rejects missing services", () => {
    expect(summarizeDependencies("include: [other.yml]\nservices: {web: {extends: other}}", [], stack).incompleteDefinition).toBe(true);
    expect(() => summarizeDependencies("volumes: {}", [], stack)).toThrow();
  });
});
