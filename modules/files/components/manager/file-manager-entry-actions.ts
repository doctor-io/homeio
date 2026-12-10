"use client";

import { useMemo } from "react";
import { toast } from "sonner";
import {
  buildDownloadUrl,
  buildZipUrl,
  toFilePath,
} from "@/modules/files/hooks/useFiles";
import type { FileInfoResponse } from "@/lib/shared/contracts/files";
import type { FileEntry } from "@/modules/files/components/file-manager-presenters";
import type {
  CreateEntryDialogState,
  FileManagerAction,
  OpenFileState,
  RenameDialogState,
} from "@/modules/files/components/manager/file-manager-state";

type AsyncMutation<TArgs, TResult = unknown> = {
  mutateAsync: (args: TArgs) => Promise<TResult>;
};

export type UseFileManagerEntryActionsArgs = {
  createEntryDialog: CreateEntryDialogState | null;
  createFileMutation: AsyncMutation<{ parentPath: string; name: string }, { path: string }>;
  createFolderMutation: AsyncMutation<{ parentPath: string; name: string }, { path: string }>;
  createLocalShareMutation: AsyncMutation<{ path: string }, { sharedPath: string }>;
  currentPath: string[];
  deleteFromTrashMutation: AsyncMutation<{ path: string }>;
  deleteLocalShareMutation: AsyncMutation<string>;
  dispatch: (action: FileManagerAction) => void;
  emptyTrashMutation: AsyncMutation<void, { deletedCount: number }>;
  fileDrafts: Record<string, string>;
  filesRootPath: string;
  getFileInfoMutation: AsyncMutation<string, FileInfoResponse>;
  includeHidden: boolean;
  isEmptyingTrash: boolean;
  isStarredView: boolean;
  isTrashView: boolean;
  moveToTrashMutation: AsyncMutation<{ path: string }, { trashPath: string }>;
  openFile: OpenFileState | null;
  openFileKey: string | null;
  openFileViewer: { mode: string; content?: string | null; mtimeMs: number } | null;
  renameDialog: RenameDialogState | null;
  renameFileEntryMutation: AsyncMutation<{ path: string; newName: string }, { path: string }>;
  restoreFromTrashMutation: AsyncMutation<{ path: string; collision: "keep-both" }, { restoredPath: string }>;
  saveFileContentMutation: AsyncMutation<{ path: string; content: string; expectedMtimeMs: number }>;
  setStatusNotice: (message: string | null) => void;
  sortedEntries: FileEntry[];
  systemHostname: string;
  systemNetworkAddress: string;
  toggleStarMutation: AsyncMutation<string, { starred: boolean }>;
  uploadAbortControllerRef: { current: AbortController | null };
  uploadFilesMutation: AsyncMutation<{
    destinationPath: string;
    files: File[];
    includeHidden: boolean;
    onProgress: (loaded: number, total: number) => void;
    signal: AbortSignal;
  }, { uploaded: unknown[]; skipped: unknown[] }>;
  unzipFileMutation: AsyncMutation<string, { destinationPath: string }>;
};

export function useFileManagerEntryActions({
  createEntryDialog,
  createFileMutation,
  createFolderMutation,
  createLocalShareMutation,
  currentPath,
  deleteFromTrashMutation,
  deleteLocalShareMutation,
  dispatch,
  emptyTrashMutation,
  fileDrafts,
  filesRootPath,
  getFileInfoMutation,
  includeHidden,
  isEmptyingTrash,
  isStarredView,
  isTrashView,
  moveToTrashMutation,
  openFile,
  openFileKey,
  openFileViewer,
  renameDialog,
  renameFileEntryMutation,
  restoreFromTrashMutation,
  saveFileContentMutation,
  setStatusNotice,
  sortedEntries,
  systemHostname,
  systemNetworkAddress,
  toggleStarMutation,
  uploadAbortControllerRef,
  uploadFilesMutation,
  unzipFileMutation,
}: UseFileManagerEntryActionsArgs) {
  return useMemo(() => {
    /** "IMG_4821.jpg" for one item, "4 items" for several. */
    function describe(entries: FileEntry[]) {
      return entries.length === 1 ? `“${entries[0].name}”` : `${entries.length} items`;
    }

    function isOpenFileAmong(entries: FileEntry[]) {
      return Boolean(openFile && entries.some((entry) => entry.path === toFilePath(openFile.path)));
    }

    /**
     * Runs one request per item, in order, and reports once at the end. One
     * failure does not stop the rest: the summary says how many went through.
     */
    async function runForEach<T>(
      entries: FileEntry[],
      run: (entry: FileEntry) => Promise<T>,
    ): Promise<{ done: { entry: FileEntry; result: T }[]; failed: { entry: FileEntry; error: string }[] }> {
      const done: { entry: FileEntry; result: T }[] = [];
      const failed: { entry: FileEntry; error: string }[] = [];
      for (const entry of entries) {
        dispatch({ type: "SET_PENDING_ENTRY_PATH", path: entry.path });
        try {
          done.push({ entry, result: await run(entry) });
        } catch (error) {
          failed.push({ entry, error: error instanceof Error ? error.message : "Failed" });
        }
      }
      dispatch({ type: "SET_PENDING_ENTRY_PATH", path: null });
      return { done, failed };
    }

    function reportFailures(failed: { entry: FileEntry; error: string }[], verb: string) {
      if (failed.length === 0) return;
      toast.error(`Could not ${verb} ${describe(failed.map((item) => item.entry))}`, {
        description: failed[0].error,
      });
    }

    async function handleMoveToTrash(entries: FileEntry[]) {
      if (entries.length === 0) return;
      const closeOpen = isOpenFileAmong(entries);
      const { done, failed } = await runForEach(entries, (entry) =>
        moveToTrashMutation.mutateAsync({ path: entry.path }),
      );
      if (closeOpen && done.length > 0) dispatch({ type: "CLOSE_FILE" });
      dispatch({ type: "CLEAR_SELECTION" });
      if (done.length > 0) {
        const trashed = done.map((item) => item.result.trashPath);
        toast.success(`${describe(done.map((item) => item.entry))} moved to Trash`, {
          action: {
            label: "Undo",
            onClick: () => {
              void (async () => {
                for (const path of trashed) {
                  try {
                    await restoreFromTrashMutation.mutateAsync({ path, collision: "keep-both" });
                  } catch {
                    // The item may have been deleted from Trash meanwhile.
                  }
                }
              })();
            },
          },
        });
      }
      reportFailures(failed, "move to Trash");
    }

    async function handleRestoreFromTrash(entries: FileEntry[]) {
      if (entries.length === 0) return;
      const { done, failed } = await runForEach(entries, (entry) =>
        restoreFromTrashMutation.mutateAsync({ path: entry.path, collision: "keep-both" }),
      );
      dispatch({ type: "CLEAR_SELECTION" });
      if (done.length > 0) {
        toast.success(
          done.length === 1
            ? `Restored to ${done[0].result.restoredPath}`
            : `${done.length} items restored where they were`,
        );
      }
      reportFailures(failed, "restore");
    }

    /** Asks first: nothing comes back from "Delete for good". */
    function handleDeleteFromTrash(entries: FileEntry[]) {
      if (entries.length === 0) return;
      dispatch({ type: "ASK_DELETE_FOREVER", entries });
    }

    async function confirmDeleteForever(entries: FileEntry[]) {
      dispatch({ type: "CANCEL_DELETE_FOREVER" });
      const { done, failed } = await runForEach(entries, (entry) =>
        deleteFromTrashMutation.mutateAsync({ path: entry.path }),
      );
      dispatch({ type: "CLEAR_SELECTION" });
      if (done.length > 0) toast.success(`${describe(done.map((item) => item.entry))} deleted for good`);
      reportFailures(failed, "delete");
    }

    function handleEmptyTrash() {
      if (!isTrashView || sortedEntries.length === 0 || isEmptyingTrash) return;
      dispatch({ type: "SHOW_EMPTY_TRASH_CONFIRM" });
    }

    async function confirmEmptyTrash() {
      dispatch({ type: "HIDE_EMPTY_TRASH_CONFIRM" });
      dispatch({ type: "SET_IS_EMPTYING_TRASH", value: true });
      try {
        const result = await emptyTrashMutation.mutateAsync(undefined);
        setStatusNotice(`Trash emptied (${result.deletedCount} item${result.deletedCount !== 1 ? "s" : ""})`);
      } catch (error) {
        setStatusNotice(error instanceof Error ? error.message : "Failed to empty Trash");
      } finally {
        dispatch({ type: "SET_IS_EMPTYING_TRASH", value: false });
      }
    }

    async function submitCreateEntryDialog() {
      if (!createEntryDialog) return;
      const name = createEntryDialog.name.trim();
      if (!name) {
        dispatch({ type: "SET_CREATE_ENTRY_ERROR", error: `Invalid ${createEntryDialog.kind} name` });
        return;
      }
      const parentPath = toFilePath(currentPath);
      try {
        const result =
          createEntryDialog.kind === "folder"
            ? await createFolderMutation.mutateAsync({ parentPath, name })
            : await createFileMutation.mutateAsync({ parentPath, name });
        dispatch({ type: "CLOSE_CREATE_ENTRY_DIALOG" });
        setStatusNotice(`${createEntryDialog.kind === "folder" ? "Folder" : "File"} created: ${result.path}`);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : `Failed to create ${createEntryDialog.kind}`;
        dispatch({ type: "SET_CREATE_ENTRY_ERROR", error: message });
        setStatusNotice(message);
      }
    }

    function handleRenameEntry(entry: FileEntry) {
      if (isTrashView) {
        setStatusNotice("Rename is disabled in Trash");
        return;
      }
      dispatch({ type: "OPEN_RENAME_DIALOG", entry });
    }

    async function submitRenameDialog() {
      if (!renameDialog) return;
      const newName = renameDialog.name.trim();
      if (!newName || newName === renameDialog.entry.name) {
        dispatch({ type: "CLOSE_RENAME_DIALOG" });
        return;
      }
      try {
        const result = await renameFileEntryMutation.mutateAsync({
          path: renameDialog.entry.path,
          newName,
        });
        dispatch({ type: "CLOSE_RENAME_DIALOG" });
        dispatch({ type: "CLEAR_SELECTION" });
        setStatusNotice(`Renamed to ${result.path.split("/").pop() ?? newName}`);
      } catch (error) {
        dispatch({
          type: "SET_RENAME_ERROR",
          error: error instanceof Error ? error.message : "Failed to rename item",
        });
      }
    }

    async function handleGetInfo(entry: FileEntry) {
      try {
        const info = await getFileInfoMutation.mutateAsync(entry.path);
        dispatch({ type: "OPEN_FILE_INFO_DIALOG", info });
      } catch (error) {
        setStatusNotice(error instanceof Error ? error.message : "Failed to get item info");
      }
    }

    async function handleToggleStar(entry: FileEntry) {
      try {
        const result = await toggleStarMutation.mutateAsync(entry.path);
        setStatusNotice(result.starred ? `Starred ${entry.name}` : `Unstarred ${entry.name}`);
      } catch (error) {
        setStatusNotice(error instanceof Error ? error.message : "Failed to toggle star");
      }
    }

    async function handleUploadFiles(files: File[]) {
      if (files.length === 0 || isTrashView || isStarredView) return;
      const totalSize = files.reduce((sum, file) => sum + file.size, 0);
      uploadAbortControllerRef.current?.abort();
      const controller = new AbortController();
      uploadAbortControllerRef.current = controller;
      dispatch({ type: "SET_UPLOAD_PROGRESS", loaded: 0, total: totalSize });
      const isCurrentUpload = () => uploadAbortControllerRef.current === controller;
      try {
        const result = await uploadFilesMutation.mutateAsync({
          destinationPath: toFilePath(currentPath),
          files,
          includeHidden,
          onProgress: (loaded, total) => {
            dispatch({ type: "SET_UPLOAD_PROGRESS", loaded, total: total || totalSize });
          },
          signal: controller.signal,
        });
        if (!isCurrentUpload()) return;
        dispatch({ type: "CLEAR_UPLOAD_PROGRESS" });
        const uploaded = result.uploaded.length;
        const skipped = result.skipped.length;
        if (uploaded > 0 && skipped === 0) setStatusNotice(`Uploaded ${uploaded} file${uploaded !== 1 ? "s" : ""}`);
        else if (uploaded > 0) setStatusNotice(`Uploaded ${uploaded}, skipped ${skipped} (already exist)`);
        else setStatusNotice(`Skipped ${skipped} file${skipped !== 1 ? "s" : ""} (already exist)`);
      } catch (error) {
        if (!isCurrentUpload()) return;
        dispatch({ type: "CLEAR_UPLOAD_PROGRESS" });
        if (error instanceof Error && error.name === "AbortError") {
          setStatusNotice("Upload canceled");
        } else {
          setStatusNotice(error instanceof Error ? error.message : "Upload failed");
        }
      } finally {
        if (uploadAbortControllerRef.current === controller) {
          uploadAbortControllerRef.current = null;
        }
      }
    }

    /**
     * One item opens its download (a folder as a zip). Several start one
     * download each through a link, a little apart, which browsers allow where
     * a burst of window.open calls would be blocked as pop-ups.
     */
    function handleDownloadEntries(entries: FileEntry[]) {
      if (entries.length === 1) {
        const [entry] = entries;
        window.open(entry.type === "folder" ? buildZipUrl(entry.path) : buildDownloadUrl(entry.path), "_blank", "noopener,noreferrer");
        return;
      }
      entries.forEach((entry, index) => {
        window.setTimeout(() => {
          const link = document.createElement("a");
          link.href = entry.type === "folder" ? buildZipUrl(entry.path) : buildDownloadUrl(entry.path);
          link.download = entry.type === "folder" ? `${entry.name}.zip` : entry.name;
          link.rel = "noopener";
          document.body.appendChild(link);
          link.click();
          link.remove();
        }, index * 400);
      });
    }

    async function handleUnzipEntry(entry: FileEntry) {
      try {
        await unzipFileMutation.mutateAsync(entry.path);
        setStatusNotice("Unzipped successfully");
      } catch (error) {
        setStatusNotice(error instanceof Error ? error.message : "Failed to unzip");
      }
    }

    async function handleShareFolder(entry: FileEntry) {
      try {
        const result = await createLocalShareMutation.mutateAsync({ path: entry.path });
        setStatusNotice(`Shared over network: /${result.sharedPath}`);
      } catch (error) {
        setStatusNotice(error instanceof Error ? error.message : "Failed to share folder");
      }
    }

    async function handleUnshareFolder(shareId: string) {
      try {
        await deleteLocalShareMutation.mutateAsync(shareId);
        setStatusNotice("Shared folder removed");
      } catch (error) {
        setStatusNotice(error instanceof Error ? error.message : "Failed to remove shared folder");
      }
    }

    async function handleCopyEntryPath(entry: FileEntry) {
      const basePath = filesRootPath ? `${filesRootPath}/${entry.path}` : `/${entry.path}`;
      const networkBase = systemNetworkAddress || systemHostname;
      const fullPath =
        entry.path === "Shared" || entry.path.startsWith("Shared/")
          ? networkBase
            ? `smb://${networkBase}${basePath}`
            : basePath
          : basePath;
      try {
        if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(fullPath);
        else {
          const el = document.createElement("textarea");
          el.value = fullPath;
          el.style.position = "fixed";
          el.style.opacity = "0";
          document.body.appendChild(el);
          el.select();
          const ok = document.execCommand("copy");
          document.body.removeChild(el);
          if (!ok) throw new Error("execCommand failed");
        }
        toast.success("Path copied to clipboard");
      } catch {
        toast.error("Could not copy automatically", { description: fullPath });
      }
    }

    async function handleSaveOpenFile() {
      if (!openFileKey || openFileViewer?.mode !== "text") return;
      let nextContent = fileDrafts[openFileKey] ?? openFileViewer.content ?? "";

      const ext = openFileKey.split(".").pop()?.toLowerCase();
      if (ext === "json") {
        try {
          nextContent = JSON.stringify(JSON.parse(nextContent), null, 2);
          dispatch({ type: "SET_FILE_DRAFT", key: openFileKey, value: nextContent });
        } catch {
          // malformed JSON — save as-is
        }
      }

      try {
        await saveFileContentMutation.mutateAsync({
          path: openFileKey,
          content: nextContent,
          expectedMtimeMs: openFileViewer.mtimeMs,
        });
        dispatch({ type: "SET_EDITOR_NOTICE", notice: "Saved" });
      } catch (error) {
        dispatch({
          type: "SET_EDITOR_NOTICE",
          notice: error instanceof Error ? error.message : "Failed to save file",
        });
      }
    }

    return {
      confirmDeleteForever,
      confirmEmptyTrash,
      handleCopyEntryPath,
      handleDeleteFromTrash,
      handleDownloadEntries,
      handleEmptyTrash,
      handleGetInfo,
      handleMoveToTrash,
      handleRenameEntry,
      handleRestoreFromTrash,
      handleSaveOpenFile,
      handleShareFolder,
      handleToggleStar,
      handleUnshareFolder,
      handleUnzipEntry,
      handleUploadFiles,
      submitCreateEntryDialog,
      submitRenameDialog,
    };
  }, [
    createEntryDialog,
    createFileMutation,
    createFolderMutation,
    createLocalShareMutation,
    currentPath,
    deleteFromTrashMutation,
    deleteLocalShareMutation,
    dispatch,
    emptyTrashMutation,
    fileDrafts,
    filesRootPath,
    getFileInfoMutation,
    includeHidden,
    isEmptyingTrash,
    isStarredView,
    isTrashView,
    moveToTrashMutation,
    openFile,
    openFileKey,
    openFileViewer,
    renameDialog,
    renameFileEntryMutation,
    restoreFromTrashMutation,
    saveFileContentMutation,
    setStatusNotice,
    sortedEntries,
    systemHostname,
    systemNetworkAddress,
    toggleStarMutation,
    uploadAbortControllerRef,
    uploadFilesMutation,
    unzipFileMutation,
  ]);
}
