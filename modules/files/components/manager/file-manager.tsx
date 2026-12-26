"use client";

import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useEffect, useMemo, useReducer, useRef, useState, type MouseEvent } from "react";
import {
  getEditorLanguage,
  normalizePathForBackend,
  type FileEntry,
} from "@/modules/files/components/file-manager-presenters";
import {
  toFilePath,
  useCreateFile,
  useCreateFolder,
  useFileContent,
  useFileEntryInfo,
  useFilesDirectory,
  useFilesRoot,
  usePasteFileEntry,
  useRenameFileEntry,
  useSaveFileContent,
  useSearchFiles,
  useStarredFiles,
  useToggleFileStar,
  useUnzipFile,
  useUploadFiles,
} from "@/modules/files/hooks/useFiles";
import {
  useCreateLocalFolderShare,
  useDeleteLocalFolderShare,
  useLocalFolderShares,
} from "@/modules/files/hooks/useLocalFolderShares";
import { useNetworkShares } from "@/modules/files/hooks/useNetworkShares";
import { useUsbDrives } from "@/modules/files/hooks/useUsbDrives";
import { useFolderWatch, useTrashSummary } from "@/modules/files/hooks/useFilesLive";
import { useGoogleDriveConnections } from "@/modules/files/hooks/useGoogleDrive";
import { Cloud } from "@/components/icons/platform-icons";
import { OsIcon } from "@/components/icons/OsIcon";
import { FILE_SIDEBAR_ICONS } from "@/components/icons/icon-assets";
import {
  useDeleteFromTrash,
  useEmptyTrash,
  useMoveToTrash,
  useRestoreFromTrash,
} from "@/modules/files/hooks/useTrashActions";
import { useSystemMetrics } from "@/modules/system/hooks/useSystemMetrics";
import { useFileManagerActions } from "@/modules/files/components/manager/file-manager-actions";
import {
  getBrowserCounts,
  getClipboardDisplayName,
  getCurrentEntries,
  getCurrentPathForDisplay,
  getDriveItems,
  getLocalSharesByPath,
  getLocationItems,
  getOpenFileDetails,
  getRemovableItems,
  getStorageSummary,
  getViewFlags,
  sidebarSections,
  sortEntries,
} from "@/modules/files/components/manager/file-manager-derived";
import { useFileManagerKeyboard } from "@/modules/files/components/manager/file-manager-keyboard";
import {
  fileManagerReducer,
  initialState,
} from "@/modules/files/components/manager/file-manager-state";
import { FileManagerView } from "@/modules/files/components/manager/file-manager-view";
import {
  clickItem,
  contextClickItem,
  marqueeSelect,
  pruneSelection,
  selectAll,
  selectedInOrder,
  type Selection,
} from "@/modules/files/lib/selection";

export function FileManager({ openRequest }: { openRequest?: { nonce: number; path: string[] } | null } = {}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const statusNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const uploadAbortControllerRef = useRef<AbortController | null>(null);
  const [state, dispatch] = useReducer(fileManagerReducer, initialState);
  // "Open in Files" from elsewhere (the launcher's search): go there once per request.
  const [seenRequest, setSeenRequest] = useState<number | null>(null);
  if (openRequest && openRequest.nonce !== seenRequest) {
    setSeenRequest(openRequest.nonce);
    dispatch({ type: "NAVIGATE_TO_PATH", path: normalizePathForBackend(openRequest.path) });
  }
  const currentUserQuery = useCurrentUser();

  const filesRootQuery = useFilesRoot();
  const viewFlags = getViewFlags(state.currentPath);
  const directoryQuery = useFilesDirectory(viewFlags.isStarredView ? [] : state.currentPath, state.includeHidden, {
    enabled: !viewFlags.isStarredView,
  });
  // The open folder and the Trash stay live while this window is open.
  useFolderWatch(viewFlags.isStarredView ? ["Trash"] : [toFilePath(state.currentPath), "Trash"]);
  const trashSummaryQuery = useTrashSummary();
  const starredFilesQuery = useStarredFiles();
  const systemMetricsQuery = useSystemMetrics();
  const networkSharesQuery = useNetworkShares();
  const localSharesQuery = useLocalFolderShares();
  const usbDrivesQuery = useUsbDrives();
  const googleDriveConnectionsQuery = useGoogleDriveConnections();
  const createFolderMutation = useCreateFolder();
  const createFileMutation = useCreateFile();
  const pasteFileEntryMutation = usePasteFileEntry();
  const createLocalShareMutation = useCreateLocalFolderShare();
  const deleteLocalShareMutation = useDeleteLocalFolderShare();
  const saveFileContentMutation = useSaveFileContent();
  const moveToTrashMutation = useMoveToTrash();
  const restoreFromTrashMutation = useRestoreFromTrash();
  const deleteFromTrashMutation = useDeleteFromTrash();
  const emptyTrashMutation = useEmptyTrash();
  const renameFileEntryMutation = useRenameFileEntry();
  const getFileInfoMutation = useFileEntryInfo();
  const toggleStarMutation = useToggleFileStar();
  const uploadFilesMutation = useUploadFiles();
  const unzipFileMutation = useUnzipFile();

  const openFilePath = state.openFile ? toFilePath(state.openFile.path) : null;
  const fileContentQuery = useFileContent(openFilePath);
  const globalSearchQuery = useSearchFiles({
    query: state.debouncedSearchQuery,
    basePath: undefined,
    includeHidden: state.includeHidden,
    enabled: state.globalSearch && state.debouncedSearchQuery.trim().length >= 2,
  });
  const isGlobalSearchActive = state.globalSearch && state.debouncedSearchQuery.trim().length >= 2;

  useEffect(() => {
    const timeoutId = setTimeout(() => {
      dispatch({ type: "SET_DEBOUNCED_SEARCH_QUERY", query: state.searchQuery });
    }, 300);
    return () => clearTimeout(timeoutId);
  }, [state.searchQuery]);

  const currentEntries = useMemo(
    () =>
      getCurrentEntries({
        directoryEntries: directoryQuery.data?.entries,
        globalEntries: globalSearchQuery.data?.entries,
        isGlobalSearchActive,
        isStarredView: viewFlags.isStarredView,
        starredEntries: starredFilesQuery.data?.entries,
      }),
    [
      directoryQuery.data?.entries,
      globalSearchQuery.data?.entries,
      isGlobalSearchActive,
      starredFilesQuery.data?.entries,
      viewFlags.isStarredView,
    ],
  );
  const sortedEntries = useMemo(
    () =>
      sortEntries({
        currentEntries,
        isGlobalSearchActive,
        searchQuery: state.searchQuery,
        sortBy: state.sortBy,
        sortDir: state.sortDir,
      }),
    [currentEntries, isGlobalSearchActive, state.searchQuery, state.sortBy, state.sortDir],
  );
  const visibleEntries = isGlobalSearchActive
    ? sortedEntries.slice(0, state.searchDisplayLimit)
    : sortedEntries;
  const hasMoreSearchResults = isGlobalSearchActive && sortedEntries.length > state.searchDisplayLimit;

  const openFileLanguage = state.openFile ? getEditorLanguage(state.openFile.entry) : "plaintext";
  const openFileViewer =
    openFilePath && fileContentQuery.data?.path === openFilePath ? fileContentQuery.data : null;
  const openFileState = getOpenFileDetails({
    fileDrafts: state.fileDrafts,
    filePath: openFilePath,
    language: openFileLanguage,
    viewer: openFileViewer,
  });
  const canSaveOpenFile = Boolean(
    openFilePath &&
      openFileViewer?.mode === "text" &&
      !fileContentQuery.isLoading &&
      !saveFileContentMutation.isPending &&
      openFileState.hasUnsavedChanges,
  );

  const storageSummary = getStorageSummary(systemMetricsQuery.data?.storage);
  const currentPathForDisplay = getCurrentPathForDisplay(state.currentPath);
  const filesRootPath = filesRootQuery.data?.rootPath ?? "";
  const isDemoMode = currentUserQuery.data?.isDemoMode ?? false;
  const localSharesByPath = useMemo(() => getLocalSharesByPath(localSharesQuery.data), [localSharesQuery.data]);
  const locationItems = useMemo(
    () => (isDemoMode ? [] : getLocationItems(networkSharesQuery.data)),
    [isDemoMode, networkSharesQuery.data],
  );
  const removableItems = useMemo(
    () => (isDemoMode ? [] : getRemovableItems(usbDrivesQuery.drives)),
    [isDemoMode, usbDrivesQuery.drives],
  );
  // At the root of a USB drive opened from Files, the drive itself (for its card and its name).
  // One mounted elsewhere, from Disks, is a normal folder.
  const currentUsbDrive = useMemo(() => {
    const item = removableItems.find(
      (candidate) => candidate.path?.[0] === "Removable" && candidate.path.join("/") === state.currentPath.join("/"),
    );
    return item ? usbDrivesQuery.drives.find((drive) => drive.id === item.driveId) ?? null : null;
  }, [removableItems, state.currentPath, usbDrivesQuery.drives]);
  const driveItems = useMemo(
    () =>
      isDemoMode
        ? []
        : getDriveItems(googleDriveConnectionsQuery.data?.connections).map((item) => ({
            ...item,
            icon: (
              <OsIcon
                src={FILE_SIDEBAR_ICONS.googleDrive}
                className="size-4 object-contain"
                fallback={<Cloud className="size-4 text-sky-400" />}
              />
            ),
            accountEmail: item.email,
          })),
    [isDemoMode, googleDriveConnectionsQuery.data],
  );
  const activeDriveConnection = useMemo(() => {
    if (!viewFlags.isDriveView) return null;
    const connectionId = state.currentPath[1];
    const conn = googleDriveConnectionsQuery.data?.connections.find((c) => c.id === connectionId);
    return conn ? { id: conn.id, email: conn.email } : null;
  }, [viewFlags.isDriveView, state.currentPath, googleDriveConnectionsQuery.data]);
  const counts = useMemo(() => getBrowserCounts(sortedEntries), [sortedEntries]);
  const clipboardDisplayName = getClipboardDisplayName(state.clipboardState);
  const contextShare =
    state.showContextMenu?.targets.length === 1 && state.showContextMenu.entry.type === "folder"
      ? localSharesByPath.get(state.showContextMenu.entry.path)
      : undefined;
  const trashItemCount = viewFlags.isTrashView
    ? (directoryQuery.data?.entries.length ?? currentEntries.length)
    : (trashSummaryQuery.data?.itemCount ?? 0);

  function setStatusNotice(message: string | null) {
    if (statusNoticeTimerRef.current) clearTimeout(statusNoticeTimerRef.current);
    dispatch({ type: "SET_STATUS_NOTICE", notice: message });
    if (message !== null) {
      statusNoticeTimerRef.current = setTimeout(() => {
        dispatch({ type: "SET_STATUS_NOTICE", notice: null });
      }, 4000);
    }
  }

  const actions = useFileManagerActions({
    clipboardState: state.clipboardState,
    createEntryDialog: state.createEntryDialog,
    createFileMutation,
    createFolderMutation,
    createLocalShareMutation,
    currentPath: state.currentPath,
    deleteFromTrashMutation,
    deleteLocalShareMutation,
    dispatch,
    emptyTrashMutation,
    fileDrafts: state.fileDrafts,
    filesRootPath,
    getFileInfoMutation,
    includeHidden: state.includeHidden,
    isEmptyingTrash: state.isEmptyingTrash,
    isStarredView: viewFlags.isStarredView,
    isTrashView: viewFlags.isTrashView,
    moveToTrashMutation,
    openFile: state.openFile,
    openFileKey: openFilePath,
    openFileViewer,
    pasteConflict: state.pasteConflict,
    pasteFileEntryMutation,
    renameDialog: state.renameDialog,
    renameFileEntryMutation,
    restoreFromTrashMutation,
    saveFileContentMutation,
    setStatusNotice,
    sortedEntries,
    systemHostname: systemMetricsQuery.data?.hostname ?? "",
    systemNetworkAddress: systemMetricsQuery.data?.wifi?.ipv4 ?? "",
    toggleStarMutation,
    uploadAbortControllerRef,
    uploadFilesMutation,
    unzipFileMutation,
  });

  useEffect(() => {
    if (!openFilePath || !openFileViewer || openFileViewer.mode !== "text") return;
    dispatch({ type: "INIT_FILE_DRAFT", key: openFilePath, value: openFileViewer.content ?? "" });
  }, [openFilePath, openFileViewer]);

  useEffect(() => {
    dispatch({ type: "SET_EDITOR_NOTICE", notice: null });
  }, [openFilePath]);

  function navigateTo(entry: FileEntry) {
    if (entry.type === "folder") {
      dispatch({ type: "NAVIGATE_TO_PATH", path: entry.path.split("/").filter(Boolean) });
      return;
    }
    dispatch({ type: "OPEN_FILE", path: entry.path.split("/").filter(Boolean), entry });
  }

  function navigateToPath(pathSegments: string[]) {
    dispatch({ type: "NAVIGATE_TO_PATH", path: normalizePathForBackend(pathSegments) });
  }

  const order = useMemo(() => visibleEntries.map((entry) => entry.path), [visibleEntries]);
  const entriesByPath = useMemo(
    () => new Map(visibleEntries.map((entry) => [entry.path, entry])),
    [visibleEntries],
  );
  const selectedEntries = useMemo(
    () =>
      selectedInOrder(state.selection, order)
        .map((path) => entriesByPath.get(path))
        .filter((entry): entry is FileEntry => Boolean(entry)),
    [entriesByPath, order, state.selection],
  );

  // A live update or a refresh can take items away; the selection follows.
  useEffect(() => {
    const pruned = pruneSelection(state.selection, order);
    if (pruned !== state.selection) dispatch({ type: "SET_SELECTION", selection: pruned });
  }, [order, state.selection]);

  function setSelection(selection: Selection) {
    dispatch({ type: "SET_SELECTION", selection });
  }

  // The selection bar comes up only once a tile's check is pressed; a plain
  // click highlights the item without it, like a desktop file manager.
  const [checking, setChecking] = useState(false);
  if (checking && state.selection.selected.size === 0) setChecking(false);

  function handleEntryClick(event: MouseEvent, entry: FileEntry) {
    rootRef.current?.focus({ preventScroll: true });
    if ((event as MouseEvent & { fromCheck?: boolean }).fromCheck) {
      setChecking(true);
      // The check of an item already highlighted by a click shows the bar, not unselects it.
      if (!checking && state.selection.selected.has(entry.path)) return;
    } else if (!event.ctrlKey && !event.metaKey && !event.shiftKey) setChecking(false);
    setSelection(
      clickItem(state.selection, entry.path, order, {
        toggle: event.ctrlKey || event.metaKey,
        range: event.shiftKey,
      }),
    );
  }

  const marqueeBase = useRef<Selection>(state.selection);

  useFileManagerKeyboard({
    rootRef,
    clipboardState: state.clipboardState,
    overlayOpen: Boolean(
      state.createEntryDialog ||
        state.renameDialog ||
        state.fileInfoDialog ||
        state.showEmptyTrashConfirm ||
        state.confirmDeleteForever ||
        state.showContextMenu ||
        state.showBackgroundContextMenu ||
        state.pasteConflict ||
        state.transferDialog,
    ),
    currentPath: state.currentPath,
    dispatch,
    isStarredView: viewFlags.isStarredView,
    isTrashView: viewFlags.isTrashView,
    onCopyEntries: actions.setClipboardFromEntries,
    onDeleteForever: actions.handleDeleteFromTrash,
    onMoveToTrash: (entries) => void actions.handleMoveToTrash(entries),
    onNavigateTo: navigateTo,
    onNavigateUp: () => dispatch({ type: "NAVIGATE_UP" }),
    onPaste: actions.handlePasteToDestination,
    onRenameEntry: actions.handleRenameEntry,
    openFileOpen: Boolean(state.openFile),
    searchQuery: state.searchQuery,
    selection: state.selection,
    sortedEntries: visibleEntries,
    viewMode: state.viewMode,
  });

  function positionMenu(event: MouseEvent, dimensions: { width: number; height: number }) {
    const rootRect = rootRef.current?.getBoundingClientRect();
    if (!rootRect) return null;
    return {
      x: Math.min(Math.max(8, event.clientX - rootRect.left), rootRect.width - dimensions.width - 8),
      y: Math.min(Math.max(8, event.clientY - rootRect.top), rootRect.height - dimensions.height - 8),
    };
  }

  return (
    <FileManagerView
      rootRef={rootRef}
      actions={actions}
      canSaveOpenFile={canSaveOpenFile}
      clipboardDisplayName={clipboardDisplayName}
      clipboardState={state.clipboardState}
      contextShare={contextShare}
      counts={counts}
      createDialog={state.createEntryDialog}
      createFilePending={createFileMutation.isPending}
      createFolderPending={createFolderMutation.isPending}
      currentEntriesCount={currentEntries.length}
      currentPath={state.currentPath}
      currentPathForDisplay={currentPathForDisplay}
      directoryErrorMessage={directoryQuery.error instanceof Error ? directoryQuery.error.message : "This folder couldn’t be opened"}
      directoryIsError={directoryQuery.isError}
      directoryIsLoading={directoryQuery.isLoading}
      disk={directoryQuery.data?.disk}
      dispatch={dispatch}
      editorNotice={state.editorNotice}
      emptyTrashPending={emptyTrashMutation.isPending}
      fileContentErrorMessage={fileContentQuery.error instanceof Error ? fileContentQuery.error.message : "This file couldn’t be opened"}
      fileContentIsError={fileContentQuery.isError}
      fileContentIsLoading={fileContentQuery.isLoading}
      fileInfoDialog={state.fileInfoDialog}
      globalSearch={state.globalSearch}
      globalSearchIsFetching={globalSearchQuery.isFetching}
      hasMoreSearchResults={hasMoreSearchResults}
      includeHidden={state.includeHidden}
      isDragOver={state.isDragOver}
      isEmptyingTrash={state.isEmptyingTrash}
      isGlobalSearchActive={isGlobalSearchActive}
      isStarredView={viewFlags.isStarredView}
      isTrashView={viewFlags.isTrashView}
      locationItems={locationItems}
      cloudItems={driveItems}
      activeDriveConnection={activeDriveConnection}
      removableItems={removableItems}
      currentUsbDrive={currentUsbDrive}
      usbEjecting={usbDrivesQuery.isEjecting}
      onMountDrive={usbDrivesQuery.mount}
      onEjectDrive={usbDrivesQuery.eject}
      onCancelUpload={() => uploadAbortControllerRef.current?.abort()}
      navigateTo={navigateTo}
      navigateToPath={navigateToPath}
      onEntryClick={handleEntryClick}
      onBackgroundClick={(additive) => {
        rootRef.current?.focus({ preventScroll: true });
        if (!additive) dispatch({ type: "CLEAR_SELECTION" });
      }}
      onMarqueeStart={(additive) => {
        rootRef.current?.focus({ preventScroll: true });
        marqueeBase.current = state.selection;
        if (!additive) dispatch({ type: "CLEAR_SELECTION" });
      }}
      onMarqueeChange={(paths, additive) => {
        const inOrder = order.filter((path) => paths.includes(path));
        setSelection(marqueeSelect(marqueeBase.current, inOrder, { additive }));
      }}
      onSelectAll={() => setSelection(selectAll(order))}
      selectedEntries={selectedEntries}
      showSelectionBar={checking}
      onPositionBackgroundContextMenu={(event) => {
        if (viewFlags.isStarredView) return;
        event.preventDefault();
        const next = positionMenu(event, { width: 240, height: viewFlags.isTrashView ? 120 : 220 });
        if (!next) return;
        dispatch({ type: "SHOW_BACKGROUND_CONTEXT_MENU", ...next });
      }}
      onPositionEntryContextMenu={(event, entry) => {
        event.preventDefault();
        event.stopPropagation();
        rootRef.current?.focus({ preventScroll: true });
        const selection = contextClickItem(state.selection, entry.path);
        setSelection(selection);
        const targets = selectedInOrder(selection, order)
          .map((path) => entriesByPath.get(path))
          .filter((candidate): candidate is FileEntry => Boolean(candidate));
        const next = positionMenu(event, { width: 240, height: targets.length > 1 ? 330 : 470 });
        if (!next) return;
        dispatch({ type: "SHOW_CONTEXT_MENU", menu: { ...next, entry, targets } });
      }}
      openFile={state.openFile}
      hasUnsavedChanges={openFileState.hasUnsavedChanges}
      openFileContent={openFileState.content}
      openFileKey={openFilePath}
      openFileLanguage={openFileLanguage}
      openFileViewer={openFileViewer}
      pasteConflict={state.pasteConflict}
      pastePending={pasteFileEntryMutation.isPending}
      pendingEntryPath={state.pendingEntryPath}
      renameDialog={state.renameDialog}
      renamePending={renameFileEntryMutation.isPending}
      searchQuery={state.searchQuery}
      selection={state.selection}
      confirmDeleteForever={state.confirmDeleteForever}
      showBackgroundContextMenu={state.showBackgroundContextMenu}
      showContextMenu={state.showContextMenu}
      showEmptyTrashConfirm={state.showEmptyTrashConfirm}
      showGoogleDriveDialog={state.showGoogleDriveDialog && !isDemoMode}
      sidebarSections={sidebarSections}
      sortedEntries={visibleEntries}
      storage={storageSummary}
      transferDialog={state.transferDialog}
      sortBy={state.sortBy}
      sortDir={state.sortDir}
      statusNotice={state.statusNotice}
      totalEntriesCount={sortedEntries.length}
      trashItemCount={trashItemCount}
      savePending={saveFileContentMutation.isPending}
      trashTotalBytes={trashSummaryQuery.data?.totalBytes ?? null}
      uploadInputRef={uploadInputRef}
      uploadPending={uploadFilesMutation.isPending}
      uploadProgress={state.uploadProgress}
      unzipPending={unzipFileMutation.isPending}
      viewMode={state.viewMode}
    />
  );
}
