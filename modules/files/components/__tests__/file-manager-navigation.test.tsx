/* @vitest-environment jsdom */

import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  mockDirectory,
  mockUseFilesDirectory,
  mockUseCurrentUser,
  mockUseNetworkShares,
  renderFileManager,
  resetFileManagerMocks,
} from "./file-manager-test-utils";

describe("FileManager navigation", () => {
  beforeEach(resetFileManagerMocks);

  it("lists Data, then the favorites in their order, with the Trash at the bottom", async () => {
    await renderFileManager();
    const places = within(screen.getByRole("navigation", { name: "Places" }));
    const labels = places
      .getAllByRole("button")
      .map((button) => button.textContent?.trim())
      .slice(0, 6);
    expect(labels).toEqual(["Data", "Media", "Pictures", "Documents", "Downloads", "Backups"]);
    expect(places.getAllByRole("button").at(-1)?.textContent).toContain("Trash");
  });

  it("shows network hosts under Locations", () => {
    mockUseNetworkShares.mockReturnValue({
      data: [
        {
          id: "share-1",
          host: "nastabib.local",
          share: "Media",
          username: "user",
          mountPath: "Network/nastabib.local/Media",
          isMounted: true,
        },
      ],
      isLoading: false,
      isError: false,
      error: null,
    });

    return renderFileManager().then(() => {
      expect(screen.getByRole("button", { name: "nastabib.local" })).toBeTruthy();
    });
  });

  it("hides network storage in demo mode", () => {
    mockUseCurrentUser.mockReturnValue({
      data: {
        id: "demo-user",
        username: "homeio",
        isDemoMode: true,
      },
      isLoading: false,
      isError: false,
      error: null,
    });
    mockUseNetworkShares.mockReturnValue({
      data: [
        {
          id: "share-1",
          host: "nastabib.local",
          share: "Media",
          username: "user",
          mountPath: "Network/nastabib.local/Media",
          isMounted: true,
        },
      ],
      isLoading: false,
      isError: false,
      error: null,
    });

    return renderFileManager().then(() => {
      expect(screen.queryByRole("button", { name: "nastabib.local" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Add location" })).toBeNull();
    });
  });

  it("opens Downloads at the folder it lives in on disk", async () => {
    await renderFileManager();
    fireEvent.click(screen.getByRole("button", { name: "Downloads" }));

    await waitFor(() => {
      const calls = mockUseFilesDirectory.mock.calls;
      expect(calls[calls.length - 1]?.[0]).toEqual(["Download"]);
    });
  });

  it("shows the data disk's free space in the sidebar", () => {
    return renderFileManager().then(() => {
      expect(screen.getByText("2.2 TB free of 4 TB")).toBeTruthy();
    });
  });

  it("empties the Trash from its banner, after asking", async () => {
    mockUseFilesDirectory.mockImplementation((pathSegments: string[]) => {
      if (pathSegments[0] === "Trash") {
        return mockDirectory([
          { name: "a.txt", path: "Trash/a.txt", type: "file" },
          { name: "b.txt", path: "Trash/b.txt", type: "file" },
        ]);
      }
      return mockDirectory([]);
    });

    await renderFileManager();
    fireEvent.click(screen.getByRole("button", { name: "Trash" }));
    fireEvent.click(await screen.findByRole("button", { name: "Empty Trash" }));
    const dialog = await screen.findByRole("alertdialog", { name: /empty the trash/i });
    fireEvent.click(within(dialog).getByRole("button", { name: /empty trash/i }));

    await waitFor(() => {
      expect(screen.getByText(/trash emptied/i)).toBeTruthy();
    });
  });

  it("opens Network storage, without the form, from the sidebar's Add a share", async () => {
    await renderFileManager();
    fireEvent.click(screen.getByRole("button", { name: "Add a share" }));
    expect(await screen.findByRole("heading", { name: "Network storage" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Add a network share" })).toBeNull();
  });
});
