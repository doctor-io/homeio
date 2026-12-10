import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/modules/docker/unmanaged-container-details", () => ({
  removeUnmanagedContainer: vi.fn(),
}));

import { POST } from "@/app/api/v1/docker/containers/[name]/remove/route";
import { removeUnmanagedContainer } from "@/lib/server/modules/docker/unmanaged-container-details";

function post(name: string, body: unknown) {
  return POST(new Request("http://localhost", { method: "POST", body: JSON.stringify(body) }), {
    params: Promise.resolve({ name }),
  });
}

describe("POST /api/v1/docker/containers/:name/remove", () => {
  beforeEach(() => {
    vi.mocked(removeUnmanagedContainer).mockReset();
  });

  it("removes the container with the chosen options", async () => {
    vi.mocked(removeUnmanagedContainer).mockResolvedValueOnce({ keptVolumes: [], imageKept: true });
    const response = await post("portainer", { deleteVolumes: true, deleteImage: false });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { keptVolumes: [], imageKept: true } });
    expect(removeUnmanagedContainer).toHaveBeenCalledWith("portainer", { deleteVolumes: true, deleteImage: false });
  });

  it("refuses a body without both choices", async () => {
    const response = await post("portainer", { deleteVolumes: "yes" });
    expect(response.status).toBe(400);
    expect(removeUnmanagedContainer).not.toHaveBeenCalled();
  });
});
