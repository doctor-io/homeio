/* @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { FileReadResponse } from "@/lib/shared/contracts/files";
import type { FileEntry } from "@/modules/files/components/file-manager-presenters";
import { FileViewer, type FileViewerProps } from "@/modules/files/components/viewers/file-viewer";
import { current, nowPlaying } from "@/lib/client/now-playing";

const file = (name: string, ext: string): FileEntry => ({
  name,
  path: `Pictures/${name}`,
  type: "file",
  ext,
  modified: "Yesterday",
  modifiedAt: "2026-10-04T10:00:00.000Z",
  mtimeMs: 0,
  sizeBytes: 2048,
});

const read = (entry: FileEntry, mode: FileReadResponse["mode"]): FileReadResponse => ({
  root: "/DATA",
  path: entry.path,
  name: entry.name,
  ext: entry.ext ?? null,
  mode,
  mimeType: null,
  sizeBytes: 2048,
  modifiedAt: entry.modifiedAt,
  mtimeMs: 0,
  content: mode === "text" ? "hello" : null,
});

function renderViewer(overrides: Partial<FileViewerProps> & Pick<FileViewerProps, "entry" | "viewer">) {
  const props: FileViewerProps = {
    isLoading: false,
    isError: false,
    errorMessage: "",
    assetUrl: (path) => `/asset/${path}`,
    siblings: [],
    folderLabel: "Data › Pictures",
    hasUnsavedChanges: false,
    editor: {
      editorKey: null,
      language: "plaintext",
      content: "",
      canSave: false,
      saving: false,
      notice: null,
      onChange: vi.fn(),
      onSave: vi.fn(),
    },
    onClose: vi.fn(),
    onOpen: vi.fn(),
    onDownload: vi.fn(),
    onTrash: vi.fn(),
    onToggleStar: vi.fn(),
    ...overrides,
  };
  render(<FileViewer {...props} />);
  return props;
}

describe("FileViewer", () => {
  it("steps through the folder's photos", () => {
    const photos = [file("a.jpg", "jpg"), file("b.jpg", "jpg"), file("c.jpg", "jpg")];
    const props = renderViewer({ entry: photos[1]!, viewer: read(photos[1]!, "image"), siblings: [...photos, file("notes.txt", "txt")] });

    fireEvent.click(screen.getByRole("button", { name: "Next photo" }));
    expect(props.onOpen).toHaveBeenCalledWith(photos[2]);
    fireEvent.click(screen.getByRole("button", { name: "Previous photo" }));
    expect(props.onOpen).toHaveBeenCalledWith(photos[0]);
  });

  it("asks before closing with unsaved edits", () => {
    const entry = file("notes.txt", "txt");
    const props = renderViewer({ entry, viewer: read(entry, "text"), hasUnsavedChanges: true });

    fireEvent.click(screen.getByRole("button", { name: "Files" }));
    expect(props.onClose).not.toHaveBeenCalled();
    const confirm = screen.getByRole("alertdialog", { name: "Discard changes?" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Discard" }));
    expect(props.onClose).toHaveBeenCalled();
  });

  it("closes straight away when everything is saved", () => {
    const entry = file("notes.txt", "txt");
    const props = renderViewer({ entry, viewer: read(entry, "text") });
    fireEvent.keyDown(screen.getByRole("dialog", { name: "notes.txt" }), { key: "Escape" });
    expect(props.onClose).toHaveBeenCalled();
  });

  it("plays the folder as a playlist", () => {
    const songs = [file("one.mp3", "mp3"), file("two.mp3", "mp3")];
    const props = renderViewer({ entry: songs[0]!, viewer: read(songs[0]!, "audio"), siblings: songs });

    expect(screen.getByRole("heading", { name: "one" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(props.onOpen).toHaveBeenCalledWith(songs[1]);
  });

  it("shows the folder's cover and keeps playing after the window closes", () => {
    const songs = [file("a.mp3", "mp3"), file("b.mp3", "mp3")];
    renderViewer({ entry: songs[0]!, viewer: read(songs[0]!, "audio"), siblings: [...songs, file("Cover.jpg", "jpg")] });
    expect(document.querySelector("img")?.getAttribute("src")).toBe("/asset/Pictures/Cover.jpg");
    cleanup();
    expect(current()?.path).toBe("Pictures/a.mp3");
    nowPlaying.stop();
    expect(current()).toBeNull();
  });

  it("offers a download for files it can't show", () => {
    const entry = file("disk.img", "img");
    const props = renderViewer({ entry, viewer: read(entry, "binary_unsupported") });
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    expect(props.onDownload).toHaveBeenCalledWith(entry);
  });

  it("waits while the response is for another file", () => {
    const entry = file("b.jpg", "jpg");
    renderViewer({ entry, viewer: read(file("a.jpg", "jpg"), "image") });
    expect(screen.getByText("Loading…")).toBeTruthy();
  });
});
