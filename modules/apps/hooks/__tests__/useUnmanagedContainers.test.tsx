/* @vitest-environment jsdom */

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  useAdoptContainer,
  useContainerDetails,
  useRemoveContainer,
} from "@/modules/apps/hooks/useUnmanagedContainers";
import { queryKeys } from "@/lib/shared/query-keys";
import { createTestQueryClient, createWrapper } from "@/test/query-client-wrapper";

function mockFetch(status: number, body: unknown) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("unmanaged container hooks", () => {
  it("reads a container's details, and nothing without a name", async () => {
    const fetchMock = mockFetch(200, { data: { name: "portainer" } });
    const client = createTestQueryClient();
    const idle = renderHook(() => useContainerDetails(null), { wrapper: createWrapper(client) });
    expect(idle.result.current.fetchStatus).toBe("idle");

    const { result } = renderHook(() => useContainerDetails("portainer"), { wrapper: createWrapper(client) });
    await waitFor(() => expect(result.current.data).toEqual({ name: "portainer" }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/docker/containers/portainer");
  });

  it("removes a container with the chosen options and refreshes the list", async () => {
    const fetchMock = mockFetch(200, { data: { keptVolumes: [], imageKept: false } });
    const client = createTestQueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useRemoveContainer(), { wrapper: createWrapper(client) });

    await act(() => result.current.mutateAsync({ containerName: "portainer", deleteVolumes: false, deleteImage: true }));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/docker/containers/portainer/remove");
    expect(JSON.parse(init.body as string)).toEqual({ deleteVolumes: false, deleteImage: true });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["docker", "unmanaged-containers"] });
  });

  it("starts a takeover and refreshes both lists", async () => {
    const fetchMock = mockFetch(202, { appId: "custom-portainer", operationId: "op-1" });
    const client = createTestQueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const { result } = renderHook(() => useAdoptContainer(), { wrapper: createWrapper(client) });

    const answer = await act(() => result.current.mutateAsync({ containerName: "portainer" }));
    expect(answer).toEqual({ appId: "custom-portainer", operationId: "op-1" });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/docker/containers/portainer/adopt");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.installedApps });
  });

  it("shows the server's own error message", async () => {
    mockFetch(409, { error: "Homeio already has an app called Portainer.", code: "app_exists" });
    const { result } = renderHook(() => useAdoptContainer(), { wrapper: createWrapper(createTestQueryClient()) });
    await expect(result.current.mutateAsync({ containerName: "portainer" })).rejects.toThrow(
      "Homeio already has an app called Portainer.",
    );
  });
});
