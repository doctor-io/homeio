/* @vitest-environment jsdom */

import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useFileManagerClipboardActions } from "@/modules/files/components/manager/file-manager-clipboard-actions";
import type { FileEntry } from "@/modules/files/components/file-manager-presenters";
import type { FileManagerAction, PasteConflictState } from "@/modules/files/components/manager/file-manager-state";

const entry = (path: string, type: "file" | "folder" = "file"): FileEntry => ({
  name: path.split("/").pop()!,
  path,
  type,
  modified: "",
  modifiedAt: "",
  mtimeMs: 0,
});

function setup(options: { taken?: string[]; pasteConflict?: PasteConflictState | null } = {}) {
  const taken = new Set(options.taken ?? []);
  const mutateAsync = vi.fn(async (args: { sourcePath: string; collision?: string }) => {
    if (taken.has(args.sourcePath) && !args.collision) throw new Error("Destination already exists");
  });
  const dispatch = vi.fn<(action: FileManagerAction) => void>();
  const setStatusNotice = vi.fn();
  const { result } = renderHook(() =>
    useFileManagerClipboardActions({
      clipboardState: null,
      dispatch,
      openFile: null,
      pasteConflict: options.pasteConflict ?? null,
      pasteFileEntryMutation: { mutateAsync },
      setStatusNotice,
    }),
  );
  return { actions: result.current, dispatch, mutateAsync, setStatusNotice };
}

const twoItemJob = {
  sourcePaths: ["Documents/b.txt", "Documents/c.txt"],
  names: ["b.txt", "c.txt"],
  operation: "move" as const,
  destinationPath: "Media",
  fromClipboard: false,
};

describe("transfers", () => {
  it("moves every item into the picked folder", async () => {
    const { actions, mutateAsync, setStatusNotice } = setup();
    await actions.transferEntries([entry("Documents/a.txt"), entry("Documents/b.txt")], "move", "Media");
    expect(mutateAsync).toHaveBeenCalledTimes(2);
    expect(mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ sourcePath: "Documents/a.txt", destinationPath: "Media", operation: "move" }),
    );
    expect(setStatusNotice).toHaveBeenCalledWith("Moved: 2 items");
  });

  it("stops on a taken name and asks, remembering where it stopped", async () => {
    const { actions, dispatch, mutateAsync } = setup({ taken: ["Documents/b.txt"] });
    await actions.transferEntries(
      [entry("Documents/a.txt"), entry("Documents/b.txt"), entry("Documents/c.txt")],
      "copy",
      "Media",
    );
    expect(mutateAsync).toHaveBeenCalledTimes(2);
    expect(dispatch).toHaveBeenCalledWith({
      type: "SHOW_PASTE_CONFLICT",
      conflict: expect.objectContaining({ index: 1, conflictName: "b.txt" }),
    });
  });

  it("applies the answer to the rest when asked to", async () => {
    const { actions, mutateAsync } = setup({ pasteConflict: { job: twoItemJob, index: 0, conflictName: "b.txt" } });
    await actions.handleConflictResolution("keep-both", true);
    expect(mutateAsync.mock.calls.map(([args]) => args.collision)).toEqual(["keep-both", "keep-both"]);
  });

  it("asks again for the next one when the answer is for this item only", async () => {
    const { actions, mutateAsync } = setup({ pasteConflict: { job: twoItemJob, index: 0, conflictName: "b.txt" } });
    await actions.handleConflictResolution("replace", false);
    expect(mutateAsync.mock.calls.map(([args]) => args.collision)).toEqual(["replace", undefined]);
  });

  it("does nothing more after Stop", async () => {
    const { actions, dispatch, mutateAsync } = setup({ pasteConflict: { job: twoItemJob, index: 0, conflictName: "b.txt" } });
    await actions.handleConflictResolution("stop");
    expect(dispatch).toHaveBeenCalledWith({ type: "HIDE_PASTE_CONFLICT" });
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("refuses to move a folder into itself or where it already is", async () => {
    const { actions, mutateAsync, setStatusNotice } = setup();
    await actions.transferEntries([entry("Media/Films", "folder")], "move", "Media/Films/2026");
    await actions.transferEntries([entry("Media/a.txt")], "move", "Media");
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(setStatusNotice).toHaveBeenCalledWith("Already in that folder");
  });
});
