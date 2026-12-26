/* @vitest-environment jsdom */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UsbDrive } from "@/lib/shared/contracts/usb";

const createShare = vi.fn();
const discoverServers = vi.fn();

vi.mock("@/modules/files/hooks/useNetworkShares", () => ({
  useNetworkShares: () => ({
    isLoading: false,
    data: [{ id: "s1", host: "nas.local", share: "Media", username: "ahmed", mountPath: "Network/nas.local/Media", isMounted: true }],
  }),
  useDiscoverNetworkServers: () => ({
    isPending: false,
    isError: false,
    mutate: (_: unknown, options: { onSuccess: (result: { servers: string[] }) => void }) => {
      discoverServers();
      options.onSuccess({ servers: ["nas.local", "backup-nas"] });
    },
  }),
  useDiscoverNetworkShares: () => ({ mutateAsync: vi.fn().mockResolvedValue({ shares: [] }) }),
  useCreateNetworkShare: () => ({ isPending: false, error: null, mutateAsync: createShare }),
  useMountNetworkShare: () => ({ isPending: false, error: null, mutate: vi.fn() }),
  useUnmountNetworkShare: () => ({ isPending: false, error: null, mutate: vi.fn() }),
  useRemoveNetworkShare: () => ({ isPending: false, error: null, mutate: vi.fn() }),
}));

import { NetworkStoragePage } from "@/modules/files/components/places/network-storage-page";
import { describeUsbDrive } from "@/modules/files/components/places/usb-drive-card";

describe("Network storage page", () => {
  beforeEach(() => {
    createShare.mockReset().mockResolvedValue({ id: "s2" });
    discoverServers.mockReset();
  });

  it("shows the shares and only the machines not added yet", () => {
    render(<NetworkStoragePage onOpenSidebar={vi.fn()} onOpenShare={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Network storage" })).toBeTruthy();
    expect(screen.getByText("Connected")).toBeTruthy();
    expect(discoverServers).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /backup-nas/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^nas\.local/ })).toBeNull();
  });

  it("opens a share from its card", () => {
    const onOpenShare = vi.fn();
    render(<NetworkStoragePage onOpenSidebar={vi.fn()} onOpenShare={onOpenShare} />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(onOpenShare).toHaveBeenCalledWith(expect.objectContaining({ mountPath: "Network/nas.local/Media" }));
  });

  it("adds a share found on the network", async () => {
    render(<NetworkStoragePage onOpenSidebar={vi.fn()} onOpenShare={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /backup-nas/ }));
    const form = screen.getByRole("dialog", { name: "Add a network share" });
    expect((within(form).getByPlaceholderText(/nas\.local or/) as HTMLInputElement).value).toBe("backup-nas");
    fireEvent.change(within(form).getByPlaceholderText("Media"), { target: { value: "Photos" } });
    fireEvent.change(within(form).getByPlaceholderText("Name on the NAS"), { target: { value: "ahmed" } });
    fireEvent.change(within(form).getByPlaceholderText("Password on the NAS"), { target: { value: "x" } });
    fireEvent.click(within(form).getByRole("button", { name: "Connect" }));
    await waitFor(() =>
      expect(createShare).toHaveBeenCalledWith({ host: "backup-nas", share: "Photos", username: "ahmed", password: "x" }),
    );
  });

  it("asks for every field before connecting", () => {
    render(<NetworkStoragePage onOpenSidebar={vi.fn()} onOpenShare={vi.fn()} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Add a share" })[0]);
    fireEvent.click(within(screen.getByRole("dialog", { name: "Add a network share" })).getByRole("button", { name: "Connect" }));
    expect(screen.getByText(/Fill in the server/)).toBeTruthy();
    expect(createShare).not.toHaveBeenCalled();
  });
});

describe("USB drive card", () => {
  it("says what the drive is", () => {
    const drive: UsbDrive = {
      id: "sdb",
      device: "/dev/sdb",
      vendor: "SanDisk",
      model: "Ultra",
      size: "64G",
      partitions: [{ name: "sdb1", fstype: "exfat", label: "SANDISK", uuid: null, size: "64G", mountpoint: "/DATA/Removable/SANDISK" }],
      isMounted: true,
      mountpoint: "/DATA/Removable/SANDISK",
      path: "Removable/SANDISK",
      label: "SANDISK",
    };
    expect(describeUsbDrive(drive)).toBe("64G · EXFAT · SanDisk Ultra");
  });
});
