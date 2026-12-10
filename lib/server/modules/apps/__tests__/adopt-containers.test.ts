import { mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const stacksRoot = { dir: "" };
vi.mock("@/lib/server/storage/data-root", () => ({ resolveStoreStacksRoot: () => stacksRoot.dir }));
vi.mock("@/lib/server/modules/docker/unmanaged-containers", () => ({ listUnmanagedContainers: vi.fn() }));
vi.mock("@/lib/server/modules/docker/stats", () => ({ dockerRequest: vi.fn() }));
vi.mock("@/lib/server/modules/docker/engine", () => ({
  dockerCall: vi.fn(),
  dockerFailed: (response: { statusCode: number }) => response.statusCode >= 400,
}));
vi.mock("@/lib/server/modules/docker/compose-runner", () => ({
  sanitizeStackName: (appId: string, displayName?: string) => (displayName || appId).toLowerCase().replace(/[^a-z0-9_-]+/g, "-"),
  runComposeUp: vi.fn(),
  runComposeDown: vi.fn(),
  runComposePull: vi.fn(),
  getComposeStatus: vi.fn(),
}));
vi.mock("@/lib/server/modules/store/custom-apps", () => ({
  upsertCustomStoreTemplate: vi.fn(),
  deleteCustomStoreTemplate: vi.fn(),
  findCustomStoreTemplateByAppId: vi.fn(async () => null),
}));
vi.mock("@/lib/server/modules/apps/stacks-repository", () => ({
  findInstalledStackByAppId: vi.fn(async () => null),
  upsertInstalledStack: vi.fn(),
}));
vi.mock("@/lib/server/modules/docker/container-customizations", () => ({ deleteContainerCustomization: vi.fn() }));
vi.mock("@/lib/server/modules/apps/service", () => ({ invalidateInstalledAppsCache: vi.fn() }));

import { listUnmanagedContainers } from "@/lib/server/modules/docker/unmanaged-containers";
import { dockerRequest } from "@/lib/server/modules/docker/stats";
import { dockerCall } from "@/lib/server/modules/docker/engine";
import { getComposeStatus, runComposeDown, runComposePull, runComposeUp } from "@/lib/server/modules/docker/compose-runner";
import { deleteCustomStoreTemplate, upsertCustomStoreTemplate } from "@/lib/server/modules/store/custom-apps";
import { findInstalledStackByAppId, upsertInstalledStack } from "@/lib/server/modules/apps/stacks-repository";
import { deleteContainerCustomization } from "@/lib/server/modules/docker/container-customizations";
import { adoptAppIdFor, runAdoptOperation } from "@/lib/server/modules/apps/adopt-containers";

const calls: string[] = [];

function unmanaged(id: string, name: string, project: string | null, extra: Record<string, unknown> = {}) {
  return { id, name, image: "img", state: "running", status: "Up", composeProject: project, displayName: null, iconUrl: null, dashboardUrl: null, webUiPort: 9443, isHomeio: false, ...extra };
}

function inspected(name: string, service: string, extra: Record<string, unknown> = {}) {
  return {
    Name: `/${name}`,
    Image: `sha256:${name}`,
    State: { Running: true },
    Config: {
      Image: `portainer/${name}:2.21.4`,
      Env: ["PATH=/usr/bin", "PASSWORD=a$b"],
      Labels: { "com.docker.compose.project": "portainer", "com.docker.compose.service": service },
    },
    HostConfig: { RestartPolicy: { Name: "unless-stopped" }, PortBindings: { "9443/tcp": [{ HostPort: "9443" }] } },
    Mounts: [{ Type: "volume", Name: "portainer_data", Source: "/x", Destination: "/data", RW: true }],
    NetworkSettings: { Networks: { portainer_default: {} } },
    ...extra,
  };
}

const params = { appId: "custom-portainer", action: "adopt" as const, containerName: "portainer", displayName: "Portainer" };
const emit = vi.fn(async () => undefined);

beforeEach(async () => {
  stacksRoot.dir = await mkdtemp(path.join(os.tmpdir(), "adopt-"));
  calls.length = 0;
  vi.useRealTimers();
  vi.mocked(listUnmanagedContainers).mockResolvedValue([unmanaged("cccc", "portainer", "portainer")] as never);
  vi.mocked(dockerRequest).mockImplementation(async (p: string) => {
    if (p === "/containers/cccc/json") return inspected("portainer", "portainer") as never;
    if (p === "/containers/dddd/json") return inspected("portainer_agent", "agent") as never;
    if (p.startsWith("/images/")) return { Config: { Env: ["PATH=/usr/bin"] } } as never;
    throw new Error(`unexpected ${p}`);
  });
  vi.mocked(dockerCall).mockReset().mockImplementation(async (p: string, o?: { method?: string }) => {
    calls.push(`${o?.method ?? "GET"} ${p}`);
    return { statusCode: 204, body: "" };
  });
  vi.mocked(runComposeUp).mockReset().mockImplementation(async () => void calls.push("up"));
  vi.mocked(runComposeDown).mockReset().mockImplementation(async () => void calls.push("down"));
  vi.mocked(getComposeStatus).mockReset().mockImplementation(async () => (calls.push("status"), "running"));
  vi.mocked(upsertCustomStoreTemplate).mockReset().mockResolvedValue({ appId: "custom-portainer", templateName: "Portainer", logoUrl: null } as never);
  vi.mocked(deleteCustomStoreTemplate).mockReset().mockResolvedValue(undefined as never);
  vi.mocked(findInstalledStackByAppId).mockReset().mockResolvedValue(null);
  vi.mocked(upsertInstalledStack).mockReset().mockImplementation(async () => void calls.push("record"));
  vi.mocked(deleteContainerCustomization).mockReset().mockResolvedValue(undefined);
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(stacksRoot.dir, { recursive: true, force: true });
});

describe("adoptAppIdFor", () => {
  it("uses the custom app slug rule", () => {
    expect(adoptAppIdFor("My Portainer!")).toBe("custom-my-portainer");
  });
});

describe("runAdoptOperation", () => {
  it("rebuilds the container under Homeio and deletes the old one", async () => {
    await runAdoptOperation("op1", params, emit, { pollMs: 1, stableMs: 3, timeoutMs: 1000 });

    const order = calls.filter((c) => /rename|^up$|^status$|^record$|DELETE \/containers/.test(c));
    expect(order[0]).toBe("POST /containers/cccc/rename?name=portainer-before-homeio");
    expect(order[1]).toBe("up");
    expect(order[2]).toBe("status");
    expect(order.at(-2)).toBe("record");
    expect(order.at(-1)).toBe("DELETE /containers/cccc");
    expect(calls).toContain("POST /containers/cccc/stop");
    expect(runComposePull).not.toHaveBeenCalled();

    const compose = await readFile(path.join(stacksRoot.dir, "custom-portainer", "docker-compose.yml"), "utf8");
    expect(compose).toMatch(/portainer_data:\n\s+external: true/);
    expect(compose).toContain("container_name: portainer");
    expect(compose).toContain("PASSWORD=a$$b");
    expect(existsSync(path.join(stacksRoot.dir, "custom-portainer", ".env"))).toBe(true);

    expect(upsertInstalledStack).toHaveBeenCalledWith(
      expect.objectContaining({ appId: "custom-portainer", status: "installed", webUiPort: 9443, markInstalledAt: true }),
    );
    expect(upsertCustomStoreTemplate).toHaveBeenCalledWith(expect.objectContaining({ name: "Portainer", acknowledgeRisks: true, sourceType: "docker-compose" }));
    // The store reads a custom app's id from a top-level name: the template's copy must not carry one.
    const sourceText = vi.mocked(upsertCustomStoreTemplate).mock.calls[0][0].sourceText;
    expect(sourceText).not.toMatch(/^name:/m);
    expect(sourceText).toContain("container_name: portainer");
    expect(deleteContainerCustomization).toHaveBeenCalledWith("portainer");
    expect(emit.mock.calls.map((c) => (c as unknown as [number, string])[1])).toEqual(["read", "saved", "rebuild", "check"]);
  });

  it("uses another compose project name than the old one, so compose leaves the old container alone", async () => {
    await runAdoptOperation("op1", params, emit, { pollMs: 1, stableMs: 3, timeoutMs: 1000 });
    const compose = await readFile(path.join(stacksRoot.dir, "custom-portainer", "docker-compose.yml"), "utf8");
    expect(compose).not.toMatch(/^name: portainer$/m);
    expect(upsertInstalledStack).toHaveBeenCalledWith(expect.objectContaining({ stackName: "portainer-homeio" }));
  });

  it("puts the old container back when the new one never runs", async () => {
    vi.mocked(getComposeStatus).mockImplementation(async () => "partial");
    await expect(runAdoptOperation("op1", params, emit, { pollMs: 1, stableMs: 3, timeoutMs: 30 })).rejects.toThrow(
      "Portainer didn't start the new way, so Homeio put the old one back.",
    );
    expect(runComposeDown).toHaveBeenCalledWith(expect.objectContaining({ removeVolumes: false }));
    expect(calls).toContain("POST /containers/cccc/rename?name=portainer");
    expect(calls).toContain("POST /containers/cccc/start");
    expect(calls).not.toContain("DELETE /containers/cccc");
    expect(deleteCustomStoreTemplate).toHaveBeenCalledWith("custom-portainer");
    expect(upsertInstalledStack).not.toHaveBeenCalled();
    expect(existsSync(path.join(stacksRoot.dir, "custom-portainer"))).toBe(false);
  });

  it("refuses when Homeio already has an app with that name", async () => {
    vi.mocked(findInstalledStackByAppId).mockResolvedValue({ appId: "custom-portainer" } as never);
    await expect(runAdoptOperation("op1", params, emit)).rejects.toThrow(
      "Homeio already has an app called Portainer. Rename this one first with Name, icon and link.",
    );
    expect(dockerCall).not.toHaveBeenCalled();
    expect(upsertCustomStoreTemplate).not.toHaveBeenCalled();
  });

  it("takes over every container of the compose project together", async () => {
    vi.mocked(listUnmanagedContainers).mockResolvedValue([
      unmanaged("cccc", "portainer", "portainer"),
      unmanaged("dddd", "portainer_agent", "portainer"),
    ] as never);
    await runAdoptOperation("op1", params, emit, { pollMs: 1, stableMs: 3, timeoutMs: 1000 });

    expect(calls).toContain("POST /containers/cccc/rename?name=portainer-before-homeio");
    expect(calls).toContain("POST /containers/dddd/rename?name=portainer_agent-before-homeio");
    expect(calls).toContain("DELETE /containers/cccc");
    expect(calls).toContain("DELETE /containers/dddd");
    const compose = await readFile(path.join(stacksRoot.dir, "custom-portainer", "docker-compose.yml"), "utf8");
    expect(compose).toContain("container_name: portainer_agent");
    expect(compose).toMatch(/^ {2}agent:$/m);
  });

  it("refuses a project that holds a Homeio container", async () => {
    vi.mocked(listUnmanagedContainers).mockResolvedValue([
      unmanaged("cccc", "portainer", "portainer"),
      unmanaged("eeee", "homeio-db", "portainer", { isHomeio: true }),
    ] as never);
    await expect(runAdoptOperation("op1", params, emit)).rejects.toThrow();
    expect(dockerCall).not.toHaveBeenCalled();
  });
});
