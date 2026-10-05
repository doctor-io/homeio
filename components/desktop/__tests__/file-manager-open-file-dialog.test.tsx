/* @vitest-environment jsdom */

import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  mockDirectory,
  mockUseFileContent,
  mockUseFilesDirectory,
  renderFileManager,
  resetFileManagerMocks,
} from "./file-manager-test-utils";

describe("FileManager viewers", () => {
  beforeEach(resetFileManagerMocks);

  it("opens a text file in the editor over the folder, and goes back with Files", async () => {
    mockUseFilesDirectory.mockReturnValue(mockDirectory([{ name: "notes.txt", path: "notes.txt", type: "file" }]));
    mockUseFileContent.mockImplementation((filePath: string | null) => {
      if (filePath === "notes.txt") {
        return {
          data: {
            root: "/DATA",
            path: "notes.txt",
            name: "notes.txt",
            ext: "txt",
            mode: "text",
            mimeType: "text/plain",
            sizeBytes: 12,
            modifiedAt: "2026-02-27T00:00:00.000Z",
            mtimeMs: 1234,
            content: "hello world",
          },
          isLoading: false,
          isError: false,
          error: null,
        };
      }
      return { data: null, isLoading: false, isError: false, error: null };
    });

    await renderFileManager();
    fireEvent.doubleClick(screen.getByRole("button", { name: /^notes\.txt/i }));

    const viewer = await screen.findByRole("dialog", { name: "notes.txt" });
    expect(within(viewer).getByRole("heading", { name: "notes.txt" })).toBeTruthy();
    expect(within(viewer).getByRole("status").textContent).toContain("Saved");

    fireEvent.click(within(viewer).getByRole("button", { name: "Files" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "notes.txt" })).toBeNull();
    });
  });

  it("ignores stale text preview data when opening an audio file", async () => {
    mockUseFilesDirectory.mockReturnValue(mockDirectory([{ name: "song.mp3", path: "song.mp3", type: "file" }]));
    mockUseFileContent.mockImplementation((filePath: string | null) => {
      if (filePath === "song.mp3") {
        return {
          data: {
            root: "/DATA",
            path: "notes.txt",
            name: "notes.txt",
            ext: "txt",
            mode: "text",
            mimeType: "text/plain",
            sizeBytes: 12,
            modifiedAt: "2026-02-27T00:00:00.000Z",
            mtimeMs: 1234,
            content: "stale text",
          },
          isLoading: false,
          isError: false,
          error: null,
        };
      }
      return { data: null, isLoading: false, isError: false, error: null };
    });

    await renderFileManager();
    fireEvent.doubleClick(screen.getByRole("button", { name: /^song\.mp3/i }));

    await waitFor(() => {
      expect(screen.getByText("Loading…")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });
});
