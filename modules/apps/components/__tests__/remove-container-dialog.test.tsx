/* @vitest-environment jsdom */

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UnmanagedContainerDetails } from "@/lib/shared/contracts/docker";

const state = vi.hoisted(() => ({ details: null as UnmanagedContainerDetails | null, mutate: vi.fn() }));

vi.mock("@/modules/apps/hooks/useUnmanagedContainers", () => ({
  useContainerDetails: () => ({ data: state.details, isLoading: false, error: null }),
  useRemoveContainer: () => ({ mutate: state.mutate, isPending: false, error: null }),
}));

import { RemoveContainerDialog } from "@/modules/apps/components/remove-container-dialog";

const details: UnmanagedContainerDetails = {
  name: "portainer",
  image: "portainer/portainer-ce:2.21.4",
  imageSizeBytes: 291 * 1024 * 1024,
  imageUsedElsewhere: false,
  ports: ["9443 → 9443"],
  mounts: [
    { kind: "volume", source: "portainer_data", target: "/data", readOnly: false, sizeBytes: 182 * 1024 * 1024 },
    { kind: "bind", source: "/var/run/docker.sock", target: "/var/run/docker.sock", readOnly: false, sizeBytes: null },
  ],
  restart: "unless-stopped",
  envCount: 2,
  composeWorkingDir: "/opt/portainer",
  projectContainers: ["portainer"],
};

const renderDialog = () =>
  render(<RemoveContainerDialog containerName="portainer" displayName="Portainer" iconUrl={null} open onOpenChange={() => undefined} />);

describe("RemoveContainerDialog", () => {
  beforeEach(() => {
    state.details = details;
    state.mutate.mockReset();
  });

  it("keeps the data and deletes the image by default", () => {
    renderDialog();
    const data = screen.getByRole("checkbox", { name: /Also delete its data/ }) as HTMLInputElement;
    const image = screen.getByRole("checkbox", { name: /Also delete its image/ }) as HTMLInputElement;
    expect(data.checked).toBe(false);
    expect(image.checked).toBe(true);
    expect(screen.getByText("182 MB")).toBeTruthy();
    expect(screen.getByText(/never deleted from here/).textContent).toContain("/var/run/docker.sock");
    expect(screen.getByText(/Running it again brings Portainer back/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(state.mutate).toHaveBeenCalledWith(
      { containerName: "portainer", deleteVolumes: false, deleteImage: true },
      expect.anything(),
    );
  });

  it("keeps an image another container uses", () => {
    state.details = { ...details, imageUsedElsewhere: true };
    renderDialog();
    const image = screen.getByRole("checkbox", { name: /Also delete its image/ }) as HTMLInputElement;
    expect(image.checked).toBe(false);
    expect(image.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(state.mutate.mock.calls[0][0]).toMatchObject({ deleteImage: false });
  });
});
