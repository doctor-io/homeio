import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/modules/docker/unmanaged-containers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/modules/docker/unmanaged-containers")>()),
  listUnmanagedContainers: vi.fn(),
}));
vi.mock("@/lib/server/modules/apps/stacks-repository", () => ({ findInstalledStackByAppId: vi.fn(), upsertInstalledStack: vi.fn() }));
vi.mock("@/lib/server/modules/store/custom-apps", () => ({
  findCustomStoreTemplateByAppId: vi.fn(async () => null),
  upsertCustomStoreTemplate: vi.fn(),
  deleteCustomStoreTemplate: vi.fn(),
}));
vi.mock("@/lib/server/modules/apps/operations", () => ({
  startStoreOperation: vi.fn(),
  StoreOperationError: class StoreOperationError extends Error {},
}));

import { POST } from "@/app/api/v1/docker/containers/[name]/adopt/route";
import { listUnmanagedContainers } from "@/lib/server/modules/docker/unmanaged-containers";
import { findInstalledStackByAppId } from "@/lib/server/modules/apps/stacks-repository";
import { startStoreOperation } from "@/lib/server/modules/apps/operations";

const post = (name: string) => POST(new Request("http://localhost", { method: "POST" }), { params: Promise.resolve({ name }) });

describe("POST /api/v1/docker/containers/:name/adopt", () => {
  beforeEach(() => {
    vi.mocked(startStoreOperation).mockReset().mockResolvedValue({ operationId: "op-1" });
    vi.mocked(findInstalledStackByAppId).mockReset().mockResolvedValue(null);
    vi.mocked(listUnmanagedContainers).mockResolvedValue([
      { name: "portainer", displayName: null, isHomeio: false },
      { name: "homeio-db", displayName: null, isHomeio: true },
    ] as never);
  });

  it("starts the takeover and answers with the operation to follow", async () => {
    const response = await post("portainer");
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ appId: "custom-portainer", operationId: "op-1" });
    expect(startStoreOperation).toHaveBeenCalledWith({ appId: "custom-portainer", action: "adopt", containerName: "portainer", displayName: "portainer" });
  });

  it("refuses when Homeio already has an app of that name", async () => {
    vi.mocked(findInstalledStackByAppId).mockResolvedValue({ appId: "custom-portainer" } as never);
    const response = await post("portainer");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "app_exists", error: expect.stringContaining("Rename this one first") });
    expect(startStoreOperation).not.toHaveBeenCalled();
  });

  it("refuses Homeio's own containers and unknown names", async () => {
    expect((await post("homeio-db")).status).toBe(409);
    expect((await post("nope")).status).toBe(404);
    expect(startStoreOperation).not.toHaveBeenCalled();
  });
});
