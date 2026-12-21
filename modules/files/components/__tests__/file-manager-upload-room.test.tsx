/* @vitest-environment jsdom */

import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  mockDirectory,
  mockUseFilesDirectory,
  mockUseSystemMetrics,
  mockUseUploadFiles,
  renderFileManager,
  resetFileManagerMocks,
} from "./file-manager-test-utils";

const GB = 1024 ** 3;
const upload = vi.fn();

function openFolder(disk: { freeBytes: number | null; onDataDisk: boolean }) {
  const directory = mockDirectory([]);
  mockUseFilesDirectory.mockReturnValue({ ...directory, data: { ...directory.data, disk } });
}

async function pick212Gb() {
  const file = new File(["x"], "library.tar");
  Object.defineProperty(file, "size", { value: 212 * GB });
  await renderFileManager();
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
}

describe("room for an upload", () => {
  beforeEach(() => {
    resetFileManagerMocks();
    upload.mockReset().mockResolvedValue({ uploaded: [], skipped: [] });
    mockUseUploadFiles.mockReturnValue({ mutateAsync: upload, isPending: false });
    // The system disk: 52.9 GB free of 86 GB.
    mockUseSystemMetrics.mockReturnValue({
      data: { storage: { mountPath: "/DATA", totalBytes: 86 * GB, availableBytes: 52.9 * GB, usedBytes: 33.1 * GB, usedPercent: 38 } },
      isLoading: false,
      isError: false,
      error: null,
    });
  });

  it("uploads to another drive with room, whatever the data disk has left", async () => {
    openFolder({ freeBytes: 4000 * GB, onDataDisk: false });
    await pick212Gb();

    await waitFor(() => expect(upload).toHaveBeenCalled());
    expect(screen.queryByText("Upload stopped")).toBeNull();
  });

  it("stops when that drive is short, without offering to clean the data disk", async () => {
    openFolder({ freeBytes: 100 * GB, onDataDisk: false });
    await pick212Gb();

    expect(screen.getByText(/needs 212 GB; 100 GB is free/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Free up space" })).toBeNull();
    expect(upload).not.toHaveBeenCalled();
  });

  it("still stops on the data disk and offers to free up space", async () => {
    openFolder({ freeBytes: 52.9 * GB, onDataDisk: true });
    await pick212Gb();

    expect(screen.getByText("Upload stopped")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Free up space" })).toBeTruthy();
    expect(upload).not.toHaveBeenCalled();
  });

  it("lets the upload go when the drive doesn't say how much room it has", async () => {
    openFolder({ freeBytes: null, onDataDisk: false });
    await pick212Gb();

    await waitFor(() => expect(upload).toHaveBeenCalled());
  });
});
