"use client";

import { useMemo } from "react";
import { toFilePath, type FilePasteCollision } from "@/modules/files/hooks/useFiles";
import type { FileEntry } from "@/modules/files/components/file-manager-presenters";
import type {
  ClipboardState,
  FileManagerAction,
  OpenFileState,
  PasteConflictState,
  TransferJob,
} from "@/modules/files/components/manager/file-manager-state";

type AsyncMutation<TArgs> = {
  mutateAsync: (args: TArgs) => Promise<unknown>;
};

export type UseFileManagerClipboardActionsArgs = {
  clipboardState: ClipboardState | null;
  dispatch: (action: FileManagerAction) => void;
  openFile: OpenFileState | null;
  pasteConflict: PasteConflictState | null;
  pasteFileEntryMutation: AsyncMutation<{
    sourcePath: string;
    destinationPath: string;
    operation: "copy" | "move";
    collision?: FilePasteCollision;
  }>;
  setStatusNotice: (message: string | null) => void;
};

/** What to do with a name that is already taken. */
export type ConflictChoice = "replace" | "keep-both" | "skip";

function isNameTaken(error: unknown) {
  return error instanceof Error && error.message.toLowerCase().includes("destination already exists");
}

function jobLabel(job: TransferJob) {
  return job.names.length === 1 ? job.names[0] ?? "item" : `${job.names.length} items`;
}

export function useFileManagerClipboardActions({
  clipboardState,
  dispatch,
  openFile,
  pasteConflict,
  pasteFileEntryMutation,
  setStatusNotice,
}: UseFileManagerClipboardActionsArgs) {
  return useMemo(() => {
    /**
     * Copies or moves the job's items one by one from `start`. The item at
     * `start` uses `first` when given; the rest use `rest`. A taken name with
     * no choice made stops the job and asks.
     */
    async function runTransfer(
      job: TransferJob,
      start = 0,
      choices: { first?: FilePasteCollision; rest?: FilePasteCollision } = {},
    ) {
      for (let index = start; index < job.sourcePaths.length; index += 1) {
        const sourcePath = job.sourcePaths[index]!;
        const collision = index === start ? choices.first ?? choices.rest : choices.rest;
        try {
          await pasteFileEntryMutation.mutateAsync({
            sourcePath,
            destinationPath: job.destinationPath,
            operation: job.operation,
            collision,
          });
        } catch (error) {
          if (isNameTaken(error) && !collision) {
            dispatch({
              type: "SHOW_PASTE_CONFLICT",
              conflict: { job, index, conflictName: job.names[index] ?? sourcePath.split("/").pop() ?? sourcePath },
            });
            return;
          }
          setStatusNotice(error instanceof Error ? error.message : `${job.operation === "copy" ? "Copy" : "Move"} failed`);
          return;
        }
      }

      setStatusNotice(`${job.operation === "copy" ? "Copied" : "Moved"}: ${jobLabel(job)}`);
      if (job.operation === "move") {
        if (job.fromClipboard) dispatch({ type: "CLEAR_CLIPBOARD" });
        if (openFile && job.sourcePaths.includes(toFilePath(openFile.path))) {
          dispatch({ type: "CLOSE_FILE" });
        }
      }
    }

    function setClipboardFromEntries(entries: FileEntry[], operation: "copy" | "move") {
      dispatch({
        type: "SET_CLIPBOARD",
        sourcePaths: entries.map((entry) => entry.path),
        names: entries.map((entry) => entry.name),
        operation,
      });
      const label = entries.length === 1 ? entries[0].name : `${entries.length} items`;
      setStatusNotice(`${operation === "copy" ? "Copied" : "Cut"}: ${label}`);
    }

    async function handlePasteToDestination(destinationPath: string, collision?: FilePasteCollision) {
      if (!clipboardState) {
        setStatusNotice("Clipboard is empty");
        return;
      }
      await runTransfer(
        { ...clipboardState, destinationPath, fromClipboard: true },
        0,
        { rest: collision },
      );
    }

    /** "Move to…" / "Copy to…": the picked folder, without the clipboard. */
    async function transferEntries(entries: FileEntry[], operation: "copy" | "move", destinationPath: string) {
      const sources = entries.filter((entry) => {
        // Into itself or where it already is: nothing to do.
        const parent = entry.path.includes("/") ? entry.path.slice(0, entry.path.lastIndexOf("/")) : "";
        if (operation === "move" && parent === destinationPath) return false;
        return destinationPath !== entry.path && !destinationPath.startsWith(`${entry.path}/`);
      });
      if (sources.length === 0) {
        setStatusNotice(operation === "move" ? "Already in that folder" : "Can't copy a folder into itself");
        return;
      }
      await runTransfer({
        sourcePaths: sources.map((entry) => entry.path),
        names: sources.map((entry) => entry.name),
        operation,
        destinationPath,
        fromClipboard: false,
      });
    }

    /** The answer to the conflict dialog; `forRest` applies it to every item left. */
    async function handleConflictResolution(choice: ConflictChoice | "stop", forRest = false) {
      if (!pasteConflict) return;
      dispatch({ type: "HIDE_PASTE_CONFLICT" });
      if (choice === "stop") return;
      await runTransfer(pasteConflict.job, pasteConflict.index, {
        first: choice,
        rest: forRest ? choice : undefined,
      });
    }

    return { handleConflictResolution, handlePasteToDestination, setClipboardFromEntries, transferEntries };
  }, [clipboardState, dispatch, openFile, pasteConflict, pasteFileEntryMutation, setStatusNotice]);
}
