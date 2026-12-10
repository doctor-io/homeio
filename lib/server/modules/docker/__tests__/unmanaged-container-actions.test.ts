import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("node:os", () => ({ hostname: () => "aaaaaaaaaaaa" }));
vi.mock("@/lib/server/modules/docker/stats", () => ({
  listContainers: vi.fn(),
  publishedPorts: () => [],
  runContainerAction: vi.fn(),
}));
vi.mock("@/lib/server/modules/docker/container-customizations", () => ({
  listContainerCustomizations: vi.fn(async () => new Map()),
}));
vi.mock("@/lib/server/modules/apps/stacks-repository", () => ({
  listInstalledStacksFromDb: vi.fn(async () => [{ stackName: "jellyfin" }]),
}));

import { listContainers, runContainerAction } from "@/lib/server/modules/docker/stats";
import {
  controlUnmanagedContainer,
  listUnmanagedContainers,
} from "@/lib/server/modules/docker/unmanaged-containers";

function container(id: string, name: string, project?: string) {
  return {
    Id: id,
    Names: [`/${name}`],
    Image: "img",
    State: "running",
    Status: "Up 1 hour",
    Labels: project ? { "com.docker.compose.project": project } : {},
  };
}

describe("controlUnmanagedContainer", () => {
  beforeEach(() => {
    vi.mocked(runContainerAction).mockReset();
    vi.mocked(listContainers).mockResolvedValue([
      container("aaaaaaaaaaaa1111", "my-homeio-app", "myhomeio"),
      container("bbbb", "my-homeio-pg", "myhomeio"),
      container("cccc", "portainer"),
      container("dddd", "jellyfin-app-1", "jellyfin"),
    ] as never);
  });

  it("marks Homeio and everything in its compose project as Homeio", async () => {
    const list = await listUnmanagedContainers();
    expect(list.map((entry) => [entry.name, entry.isHomeio])).toEqual([
      ["my-homeio-app", true],
      ["my-homeio-pg", true],
      ["portainer", false],
    ]);
  });

  it("restarts a container Homeio did not deploy", async () => {
    await controlUnmanagedContainer("portainer", "restart");
    expect(runContainerAction).toHaveBeenCalledWith("cccc", "restart");
  });

  it("never stops Homeio's own database", async () => {
    await expect(controlUnmanagedContainer("my-homeio-pg", "stop")).rejects.toMatchObject({
      code: "homeio_container",
      statusCode: 409,
    });
    expect(runContainerAction).not.toHaveBeenCalled();
  });

  it("refuses apps Homeio manages and unknown names", async () => {
    await expect(controlUnmanagedContainer("jellyfin-app-1", "stop")).rejects.toMatchObject({
      code: "container_not_found",
    });
    await expect(controlUnmanagedContainer("nope", "start")).rejects.toMatchObject({ statusCode: 404 });
    expect(runContainerAction).not.toHaveBeenCalled();
  });
});
