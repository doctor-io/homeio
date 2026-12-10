import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("node:os", () => ({ hostname: () => "aaaaaaaaaaaa" }));
vi.mock("@/lib/server/modules/docker/stats", () => ({
  listContainers: vi.fn(),
  publishedPorts: () => [],
  runContainerAction: vi.fn(),
  dockerRequest: vi.fn(),
}));
vi.mock("@/lib/server/modules/docker/engine", () => ({
  dockerCall: vi.fn(),
  dockerFailed: (response: { statusCode: number }) => response.statusCode >= 400,
}));
vi.mock("@/lib/server/modules/docker/container-customizations", () => ({
  listContainerCustomizations: vi.fn(async () => new Map()),
  deleteContainerCustomization: vi.fn(),
}));
vi.mock("@/lib/server/modules/apps/stacks-repository", () => ({
  listInstalledStacksFromDb: vi.fn(async () => []),
}));

import { dockerCall } from "@/lib/server/modules/docker/engine";
import { dockerRequest, listContainers } from "@/lib/server/modules/docker/stats";
import { deleteContainerCustomization } from "@/lib/server/modules/docker/container-customizations";
import {
  getUnmanagedContainerDetails,
  removeUnmanagedContainer,
} from "@/lib/server/modules/docker/unmanaged-container-details";

const listed = (id: string, name: string, project?: string, imageId = "sha256:img") => ({
  Id: id,
  Names: [`/${name}`],
  Image: "portainer/portainer-ce:2.21.4",
  ImageID: imageId,
  State: "running",
  Status: "Up 1 hour",
  Labels: project ? { "com.docker.compose.project": project } : {},
});

const inspect = {
  Name: "/portainer",
  Image: "sha256:img",
  Config: {
    Image: "portainer/portainer-ce:2.21.4",
    Env: ["PATH=/usr/bin", "TZ=Europe/Paris", "LOG=debug"],
    Labels: { "com.docker.compose.project": "portainer", "com.docker.compose.project.working_dir": "/opt/portainer" },
  },
  HostConfig: {
    RestartPolicy: { Name: "unless-stopped" },
    PortBindings: { "9443/tcp": [{ HostPort: "9443" }], "53/udp": [{ HostPort: "5353" }] },
  },
  Mounts: [
    { Type: "volume", Name: "portainer_data", Source: "/var/lib/docker/volumes/portainer_data/_data", Destination: "/data", RW: true },
    { Type: "bind", Source: "/var/run/docker.sock", Destination: "/var/run/docker.sock", RW: false },
  ],
};

function answerDocker(overrides: Record<string, unknown> = {}) {
  vi.mocked(dockerRequest).mockImplementation(async (path: string) => {
    if (path in overrides) return overrides[path] as never;
    if (path === "/containers/cccc/json") return inspect as never;
    if (path.startsWith("/images/")) return { Size: 291_000_000, Config: { Env: ["PATH=/usr/bin"] } } as never;
    if (path === "/system/df?type=volume") return { Volumes: [{ Name: "portainer_data", UsageData: { Size: 182_000_000 } }] } as never;
    throw new Error(`unexpected ${path}`);
  });
}

describe("unmanaged container details", () => {
  beforeEach(() => {
    vi.mocked(dockerCall).mockReset().mockResolvedValue({ statusCode: 204, body: "" });
    vi.mocked(deleteContainerCustomization).mockReset();
    vi.mocked(listContainers).mockResolvedValue([
      listed("aaaaaaaaaaaa1111", "homeio", "myhomeio", "sha256:homeio"),
      listed("cccc", "portainer", "portainer"),
      listed("dddd", "portainer_agent", "portainer", "sha256:agent"),
    ] as never);
    answerDocker();
  });

  it("describes how a container runs", async () => {
    const details = await getUnmanagedContainerDetails("portainer");
    expect(details).toMatchObject({
      name: "portainer",
      image: "portainer/portainer-ce:2.21.4",
      imageSizeBytes: 291_000_000,
      imageUsedElsewhere: false,
      ports: ["9443 → 9443", "5353 → 53/udp"],
      restart: "unless-stopped",
      envCount: 2,
      composeWorkingDir: "/opt/portainer",
      projectContainers: ["portainer", "portainer_agent"],
    });
    expect(details.mounts).toEqual([
      { kind: "volume", source: "portainer_data", target: "/data", readOnly: false, sizeBytes: 182_000_000 },
      { kind: "bind", source: "/var/run/docker.sock", target: "/var/run/docker.sock", readOnly: true, sizeBytes: null },
    ]);
  });

  it("reads Docker's -1 volume size as unknown", async () => {
    answerDocker({ "/system/df?type=volume": { Volumes: [{ Name: "portainer_data", UsageData: { Size: -1 } }] } });
    const details = await getUnmanagedContainerDetails("portainer");
    expect(details.mounts[0].sizeBytes).toBeNull();
  });

  it("refuses Homeio's own container", async () => {
    await expect(getUnmanagedContainerDetails("homeio")).rejects.toMatchObject({ code: "homeio_container" });
  });

  it("removes the container without its anonymous volumes and forgets its customization", async () => {
    const result = await removeUnmanagedContainer("portainer", { deleteVolumes: false, deleteImage: false });
    expect(dockerCall).toHaveBeenCalledTimes(1);
    expect(dockerCall).toHaveBeenCalledWith("/containers/cccc?force=true", { method: "DELETE" });
    expect(deleteContainerCustomization).toHaveBeenCalledWith("portainer");
    expect(result).toEqual({ keptVolumes: [], imageKept: true });
  });

  it("deletes volumes but never a bind folder, and keeps one still in use", async () => {
    vi.mocked(dockerCall).mockImplementation(async (path: string) =>
      path.startsWith("/volumes/") ? { statusCode: 409, body: "volume is in use" } : { statusCode: 204, body: "" },
    );
    const result = await removeUnmanagedContainer("portainer", { deleteVolumes: true, deleteImage: false });
    const paths = vi.mocked(dockerCall).mock.calls.map(([path]) => path);
    expect(paths).toEqual(["/containers/cccc?force=true", "/volumes/portainer_data"]);
    expect(result.keptVolumes).toEqual(["portainer_data"]);
  });

  it("deletes the image without force and keeps it when another container needs it", async () => {
    vi.mocked(dockerCall).mockImplementation(async (path: string) =>
      path.startsWith("/images/") ? { statusCode: 409, body: "image is being used" } : { statusCode: 204, body: "" },
    );
    const result = await removeUnmanagedContainer("portainer", { deleteVolumes: false, deleteImage: true });
    expect(dockerCall).toHaveBeenLastCalledWith(`/images/${encodeURIComponent("portainer/portainer-ce:2.21.4")}`, { method: "DELETE" });
    expect(result.imageKept).toBe(true);
  });

  it("never removes Homeio's own container", async () => {
    await expect(removeUnmanagedContainer("homeio", { deleteVolumes: true, deleteImage: true })).rejects.toMatchObject({
      code: "homeio_container",
    });
    expect(dockerCall).not.toHaveBeenCalled();
  });
});
