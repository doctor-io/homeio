"use client";

import { FileManagerSidebar, FileManagerToolbar, type FileManagerSidebarItem, type RemovableSidebarItem, type CloudSidebarItem, type StorageGauge } from "@/modules/files/components/file-manager-chrome";
import { formatFileSize } from "@/modules/files/components/file-manager-presenters";
import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Upload } from "@/components/icons/platform-icons";
import { NetworkStoragePage } from "@/modules/files/components/places/network-storage-page";
import { UsbDriveCard } from "@/modules/files/components/places/usb-drive-card";
import type { UsbDrive } from "@/lib/shared/contracts/usb";
import { FileHistoryPanel } from "@/modules/files/components/panels/file-history-panel";
import { FileHistorySettingsDialog } from "@/modules/files/components/dialogs/file-history-settings";
import { FileViewer } from "@/modules/files/components/viewers/file-viewer";
import { normalizePathForDisplay } from "@/modules/files/components/file-manager-presenters";
import { SelectionBar } from "@/modules/files/components/content/selection-bar";
import type { ConflictChoice } from "@/modules/files/components/manager/file-manager-clipboard-actions";
import { FileManagerFileArea } from "@/modules/files/components/content/file-manager-content";
import { FileManagerDialogLayer } from "@/modules/files/components/manager/file-manager-dialog-layer";
import { validateEntryName } from "@/modules/files/components/manager/file-manager-derived";
import { GoogleDrivePanel } from "@/modules/files/components/panels/google-drive-panel";
import {
  ALMOST_FULL_PERCENT,
  DiskFullBanner,
  FreeUpAside,
  FreeUpDialog,
  UploadStopped,
  uploadThatWontFit,
} from "@/modules/files/components/dialogs/free-up-space";
import { buildAssetUrl, toFilePath } from "@/modules/files/hooks/useFiles";
import { useState } from "react";
import { toast } from "sonner";
import type { DiskPartition } from "@/lib/shared/contracts/disks";
import { FormatDialog } from "@/modules/system/components/disk-manager";
import { useDisks } from "@/modules/system/hooks/useDisks";
import { createFolder } from "@/modules/files/hooks/files-api";
import { cn } from "@/lib/utils";
import type { MouseEvent, RefObject } from "react";
import type { FileEntry } from "@/modules/files/components/file-manager-presenters";
import type { FileInfoResponse, FileReadResponse, FolderDisk } from "@/lib/shared/contracts/files";
import type { ClipboardState, ContextMenuState, CreateEntryDialogState, FileManagerAction, OpenFileState, PasteConflictState, RenameDialogState, TransferDialogState, ViewMode } from "@/modules/files/components/manager/file-manager-state";
import type { Selection } from "@/modules/files/lib/selection";
import { filesFromDrop } from "@/modules/files/lib/upload-paths";

type FileManagerViewProps = {
  rootRef: RefObject<HTMLDivElement | null>;
  actions: {
    confirmDeleteForever: (entries: FileEntry[]) => Promise<void>;
    confirmEmptyTrash: () => Promise<void>;
    handleConflictResolution: (choice: ConflictChoice | "stop", forRest?: boolean) => Promise<void>;
    transferEntries: (entries: FileEntry[], operation: "copy" | "move", destinationPath: string) => Promise<void>;
    handleCopyEntryPath: (entry: FileEntry) => Promise<void>;
    handleDeleteFromTrash: (entries: FileEntry[]) => void;
    handleDownloadEntries: (entries: FileEntry[]) => void;
    handleUnzipEntry: (entry: FileEntry) => Promise<void>;
    handleEmptyTrash: () => void;
    handleGetInfo: (entry: FileEntry) => Promise<void>;
    handleMoveToTrash: (entries: FileEntry[]) => Promise<void>;
    handlePasteToDestination: (destinationPath: string) => Promise<void>;
    handleRenameEntry: (entry: FileEntry) => void;
    handleRestoreFromTrash: (entries: FileEntry[]) => Promise<void>;
    handleSaveOpenFile: () => Promise<void>;
    handleShareFolder: (entry: FileEntry) => Promise<void>;
    handleUnshareFolder: (shareId: string) => Promise<void>;
    handleUploadFiles: (files: File[]) => Promise<void>;
    setClipboardFromEntries: (entries: FileEntry[], operation: "copy" | "move") => void;
    submitCreateEntryDialog: () => Promise<void>;
    submitRenameDialog: () => Promise<void>;
  };
  canSaveOpenFile: boolean;
  clipboardDisplayName: string | null;
  clipboardState: ClipboardState | null;
  contextShare: { id: string } | undefined;
  counts: { fileCount: number; folderCount: number };
  createDialog: CreateEntryDialogState | null;
  createFilePending: boolean;
  createFolderPending: boolean;
  currentEntriesCount: number;
  currentPath: string[];
  currentPathForDisplay: string[];
  directoryErrorMessage: string;
  directoryIsError: boolean;
  directoryIsLoading: boolean;
  /** The disk the open folder is on; undefined until its listing says. */
  disk: FolderDisk | undefined;
  dispatch: (action: FileManagerAction) => void;
  editorNotice: string | null;
  emptyTrashPending: boolean;
  fileContentErrorMessage: string;
  fileContentIsError: boolean;
  fileContentIsLoading: boolean;
  fileInfoDialog: FileInfoResponse | null;
  globalSearch: boolean;
  globalSearchIsFetching: boolean;
  hasMoreSearchResults: boolean;
  includeHidden: boolean;
  isDragOver: boolean;
  isEmptyingTrash: boolean;
  isGlobalSearchActive: boolean;
  isTrashView: boolean;
  locationItems: FileManagerSidebarItem[];
  cloudItems: CloudSidebarItem[];
  activeDriveConnection: { id: string; email: string } | null;
  removableItems: RemovableSidebarItem[];
  /** The USB drive whose root is open, if any. */
  currentUsbDrive: UsbDrive | null;
  usbEjecting: boolean;
  onMountDrive: (driveId: string) => void;
  onEjectDrive: (driveId: string) => void;
  onCancelUpload: () => void;
  navigateTo: (entry: FileEntry) => void;
  navigateToPath: (pathSegments: string[]) => void;
  onEntryClick: (event: MouseEvent, entry: FileEntry) => void;
  onBackgroundClick: (additive: boolean) => void;
  onMarqueeStart: (additive: boolean) => void;
  onMarqueeChange: (paths: string[], additive: boolean) => void;
  onSelectAll: () => void;
  /** The selection as entries, in display order. */
  selectedEntries: FileEntry[];
  /** True once a tile's check was pressed: plain clicks select without the bar. */
  showSelectionBar: boolean;
  onPositionBackgroundContextMenu: (event: MouseEvent) => void;
  onPositionEntryContextMenu: (event: MouseEvent, entry: FileEntry) => void;
  hasUnsavedChanges: boolean;
  /** The open text file is being saved. */
  savePending: boolean;
  openFile: OpenFileState | null;
  openFileContent: string;
  openFileKey: string | null;
  openFileLanguage: string;
  openFileViewer: FileReadResponse | null;
  pasteConflict: PasteConflictState | null;
  pastePending: boolean;
  pendingEntryPath: string | null;
  renameDialog: RenameDialogState | null;
  renamePending: boolean;
  searchQuery: string;
  selection: Selection;
  confirmDeleteForever: FileEntry[] | null;
  showBackgroundContextMenu: { x: number; y: number } | null;
  showContextMenu: ContextMenuState | null;
  showEmptyTrashConfirm: boolean;
  showGoogleDriveDialog: boolean;
  sortedEntries: FileEntry[];
  storage: StorageGauge;
  transferDialog: TransferDialogState | null;
  sortBy: "name" | "modified" | "size";
  sortDir: "asc" | "desc";
  statusNotice: string | null;
  totalEntriesCount: number;
  trashItemCount: number;
  /** Total size of the Trash, when known. */
  trashTotalBytes: number | null;
  uploadInputRef: RefObject<HTMLInputElement | null>;
  uploadPending: boolean;
  uploadProgress: { loaded: number; total: number; waiting?: boolean } | null;
  unzipPending: boolean;
  viewMode: ViewMode;
};

export function FileManagerView({
  rootRef,
  actions,
  canSaveOpenFile,
  clipboardDisplayName,
  clipboardState,
  contextShare,
  counts,
  createDialog,
  createFilePending,
  createFolderPending,
  currentEntriesCount,
  currentPath,
  currentPathForDisplay,
  directoryErrorMessage,
  directoryIsError,
  directoryIsLoading,
  disk,
  dispatch,
  editorNotice,
  emptyTrashPending,
  fileContentErrorMessage,
  fileContentIsError,
  fileContentIsLoading,
  fileInfoDialog,
  globalSearch,
  globalSearchIsFetching,
  hasMoreSearchResults,
  hasUnsavedChanges,
  savePending,
  includeHidden,
  isDragOver,
  isEmptyingTrash,
  isGlobalSearchActive,
  isTrashView,
  locationItems,
  cloudItems,
  activeDriveConnection,
  removableItems,
  currentUsbDrive,
  usbEjecting,
  onMountDrive,
  onEjectDrive,
  onCancelUpload,
  navigateTo,
  navigateToPath,
  onEntryClick,
  onBackgroundClick,
  onMarqueeStart,
  onMarqueeChange,
  onSelectAll,
  selectedEntries,
  showSelectionBar,
  confirmDeleteForever,
  onPositionBackgroundContextMenu,
  onPositionEntryContextMenu,
  openFile,
  openFileContent,
  openFileKey,
  openFileLanguage,
  openFileViewer,
  pasteConflict,
  pastePending,
  pendingEntryPath,
  renameDialog,
  renamePending,
  searchQuery,
  selection,
  showBackgroundContextMenu,
  showContextMenu,
  showEmptyTrashConfirm,
  showGoogleDriveDialog,
  sortedEntries,
  storage,
  transferDialog,
  sortBy,
  sortDir,
  statusNotice,
  totalEntriesCount,
  trashItemCount,
  trashTotalBytes,
  uploadInputRef,
  uploadPending,
  uploadProgress,
  unzipPending,
  viewMode,
}: FileManagerViewProps) {
  // Narrow panels show the places list and the file list one at a time; the
  // switch itself is CSS (see @container/files below), so there is no width to
  // measure and no observer to mis-time. This state only remembers whether the
  // user opened the list while it was hidden.
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [historyEntry, setHistoryEntry] = useState<FileEntry | null>(null);
  const [historySettings, setHistorySettings] = useState(false);
  // Bumped by the sidebar's "Add a share": the Network page opens with the form.
  const isNetworkPage = currentPath.length === 1 && currentPath[0] === "Network";

  const title = isTrashView
    ? "Trash"
    : currentUsbDrive
      ? currentUsbDrive.label
      : currentPathForDisplay.length > 0
        ? currentPathForDisplay[currentPathForDisplay.length - 1]!
        : "Data";
  const subtitle = describeFolder({
    clipboardDisplayName,
    clipboardOperation: clipboardState?.operation ?? null,
    counts,
    isGlobalSearchActive,
    selectedCount: selectedEntries.length,
    totalEntriesCount,
    trash: isTrashView ? { count: currentEntriesCount, bytes: trashTotalBytes } : null,
  });
  const canUpload = !isTrashView;
  const [freeUpOpen, setFreeUpOpen] = useState(false);
  const [formatting, setFormatting] = useState<{ partition: DiskPartition; diskName: string } | null>(null);
  const disks = useDisks();
  // The same disk the disk manager lists under "Plugged in", for its format dialog.
  const usbDisk = currentUsbDrive ? disks.data?.disks.find((disk) => disk.device === currentUsbDrive.device) : undefined;
  const usbPartition = usbDisk?.partitions[0];

  /** "Back up this drive": everything on it into Backups/USB/<label> <date>, as a normal copy. */
  async function backUpDrive() {
    if (!currentUsbDrive) return;
    const name = `${currentUsbDrive.label} ${new Date().toISOString().slice(0, 10)}`;
    try {
      await createFolder({ parentPath: "Backups", name: "USB" }).catch(() => undefined);
      await createFolder({ parentPath: "Backups/USB", name }).catch(() => undefined);
      await actions.transferEntries(sortedEntries, "copy", `Backups/USB/${name}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The backup didn’t start.");
    }
  }
  const [uploadStopped, setUploadStopped] = useState<{ name: string; needsBytes: number; freeBytes: number } | null>(null);
  const space = { percent: storage.percent, freeBytes: storage.freeBytes, totalBytes: storage.totalBytes };
  const almostFull = storage.text !== null && storage.percent >= ALMOST_FULL_PERCENT;
  // Any folder can be another disk's mount (/DATA/sdc1), so the listing says. The
  // guess only covers the moment before it loads, to keep the banner steady.
  const onDataDisk = disk?.onDataDisk ?? (!currentUsbDrive && currentPath[0] !== "Network");

  function startUpload(files: File[]) {
    const freeBytes = disk?.freeBytes ?? null;
    const tooBig = uploadThatWontFit(files, freeBytes);
    if (tooBig && freeBytes !== null) {
      setUploadStopped({ ...tooBig, freeBytes });
      return;
    }
    void actions.handleUploadFiles(files);
  }

  return (
    <div
      ref={rootRef}
      // Focusable so the keyboard belongs to this window only: keys are read
      // from here, not from the whole page.
      tabIndex={-1}
      className="@container/files relative flex h-full gap-3.5 px-3.5 pb-3.5 font-sans text-fg outline-none"
      onClick={() => {
        dispatch({ type: "HIDE_CONTEXT_MENU" });
        dispatch({ type: "HIDE_BACKGROUND_CONTEXT_MENU" });
      }}
    >
      <FileManagerSidebar
        sidebarOpen={sidebarOpen}
        currentPath={currentPath}
        isTrashView={isTrashView}
        locationItems={locationItems}
        cloudItems={cloudItems}
        removableItems={removableItems}
        storage={storage}
        trashItemCount={trashItemCount}
        onNavigateToPath={(path) => {
          navigateToPath(path);
          setHistoryEntry(null);
          setSidebarOpen(false);
        }}
        onOpenNetworkDialog={() => {
          navigateToPath(["Network"]);
          setSidebarOpen(false);
        }}
        onOpenGoogleDriveDialog={() => dispatch({ type: "SHOW_GOOGLE_DRIVE_DIALOG" })}
        onMountDrive={onMountDrive}
        onEjectDrive={onEjectDrive}
      />
      {activeDriveConnection ? (
        <div className="min-w-0 flex-1 overflow-hidden rounded-[24px] bg-bg">
          <GoogleDrivePanel
            connectionId={activeDriveConnection.id}
            accountEmail={activeDriveConnection.email}
            onManageAccounts={() => dispatch({ type: "SHOW_GOOGLE_DRIVE_DIALOG" })}
          />
        </div>
      ) : isNetworkPage ? (
        <div
          className={cn(
            "relative min-w-0 flex-1 flex-col overflow-hidden rounded-[24px] bg-bg @2xl/files:flex",
            sidebarOpen ? "hidden" : "flex",
          )}
        >
          <NetworkStoragePage
            onOpenSidebar={() => setSidebarOpen(true)}
            onOpenShare={(share) => navigateToPath(share.mountPath.split("/").filter(Boolean))}
          />
        </div>
      ) : (
      <div
        className={cn(
          "relative min-w-0 flex-1 flex-col overflow-hidden rounded-[24px] bg-bg @2xl/files:flex",
          sidebarOpen ? "hidden" : "flex",
        )}
      >
        <div className="shrink-0 px-[22px] pt-[22px] pb-1">
          <FileManagerToolbar
            onOpenSidebar={() => setSidebarOpen(true)}
            onOpenHistorySettings={() => setHistorySettings(true)}
            currentPath={currentPath}
            currentPathForDisplay={currentPathForDisplay}
            rootLabel="Data"
            showPath={!isTrashView && !currentUsbDrive}
            title={title}
            subtitle={subtitle}
            canUpload={canUpload}
            globalSearch={globalSearch}
            globalSearchIsFetching={globalSearchIsFetching}
            includeHidden={includeHidden}
            searchQuery={searchQuery}
            sortBy={sortBy}
            sortDir={sortDir}
            uploadFilesPending={uploadPending}
            uploadInputRef={uploadInputRef}
            viewMode={viewMode}
            onSetSortBy={(by) => dispatch({ type: "SET_SORT_BY", by })}
            onNavigateToPath={navigateToPath}
            onSearchQueryChange={(query) => dispatch({ type: "SET_SEARCH_QUERY", query })}
            onSetViewMode={(mode) => dispatch({ type: "SET_VIEW_MODE", mode })}
            onToggleGlobalSearch={() => dispatch({ type: "TOGGLE_GLOBAL_SEARCH" })}
            onToggleIncludeHidden={() => dispatch({ type: "TOGGLE_INCLUDE_HIDDEN" })}
            onToggleSortDir={() => dispatch({ type: "TOGGLE_SORT_DIR" })}
            onUploadInputChange={startUpload}
          />
        </div>
        {almostFull && onDataDisk && !isTrashView ? <DiskFullBanner space={space} onFreeUp={() => setFreeUpOpen(true)} /> : null}
        {currentUsbDrive ? (
          <UsbDriveCard
            drive={currentUsbDrive}
            drivePath={toFilePath(currentPath)}
            onBackUp={() => void backUpDrive()}
            onFormat={usbDisk && usbPartition ? () => setFormatting({ partition: usbPartition, diskName: usbDisk.model ?? currentUsbDrive.label }) : null}
            ejecting={usbEjecting}
            onEject={() => {
              onEjectDrive(currentUsbDrive.id);
              navigateToPath([]);
            }}
          />
        ) : null}
        <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
        <FileManagerFileArea
          directoryErrorMessage={directoryErrorMessage}
          directoryIsError={directoryIsError}
          directoryIsLoading={directoryIsLoading}
          globalSearchIsFetching={globalSearchIsFetching}
          hasMoreSearchResults={hasMoreSearchResults}
          isGlobalSearchActive={isGlobalSearchActive}
          isTrashView={isTrashView}
          openFile={openFile}
          pendingEntryPath={pendingEntryPath}
          searchQuery={searchQuery}
          selectedFiles={selection.selected}
          sortedEntries={sortedEntries}
          totalEntriesCount={totalEntriesCount}
          viewMode={viewMode}
          onBackgroundContextMenu={onPositionBackgroundContextMenu}
          onBackgroundClick={onBackgroundClick}
          onMarqueeStart={onMarqueeStart}
          onMarqueeChange={onMarqueeChange}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node)) {
              dispatch({ type: "SET_DRAG_OVER", value: false });
            }
          }}
          onDragOver={(event) => {
            // Only files from the computer upload; a folder dragged to the sidebar is not one.
            if (isTrashView || !event.dataTransfer.types.includes("Files")) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
            dispatch({ type: "SET_DRAG_OVER", value: true });
          }}
          onDrop={(event) => {
            event.preventDefault();
            dispatch({ type: "SET_DRAG_OVER", value: false });
            if (isTrashView || !event.dataTransfer.types.includes("Files")) return;
            void filesFromDrop(event.dataTransfer).then(startUpload, () => toast.error("Couldn’t read the dropped folder."));
          }}
          onEntryClick={onEntryClick}
          onEntryContextMenu={onPositionEntryContextMenu}
          onLoadMoreSearch={() => dispatch({ type: "LOAD_MORE_SEARCH" })}
          onOpenEntry={navigateTo}
          onEmptyTrash={actions.handleEmptyTrash}
          emptyTrashDisabled={isEmptyingTrash || emptyTrashPending || currentEntriesCount === 0}
          onRestoreEntry={(entry) => {
            void actions.handleRestoreFromTrash([entry]);
          }}
        />
        </div>
        {almostFull && onDataDisk && !isTrashView ? (
          <div className="hidden shrink-0 pt-4 pr-[22px] pb-4 @6xl/files:block">
            <FreeUpAside
              space={space}
              onFreeUp={() => setFreeUpOpen(true)}
              onReviewDownloads={() => navigateToPath(["Download"])}
            />
          </div>
        ) : null}
        </div>
        {isDragOver && canUpload ? (
          <div
            aria-label="Drop to upload"
            className="animate-homeio-in pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-3 rounded-[24px] border-[3px] border-dashed border-accent-fill bg-[rgba(228,237,253,0.82)] px-6 text-center backdrop-blur-[6px] dark:bg-[rgba(26,102,224,0.14)]"
          >
            <span className="relative">
              <HomeioIcon name="folder-data" size={96} className="animate-homeio-float" />
              <span className="absolute -right-2.5 -bottom-2.5 flex size-10 items-center justify-center rounded-full border-[3px] border-surface bg-accent-fill text-white">
                <Upload className="size-[18px]" />
              </span>
            </span>
            <span className="text-[26px] font-extrabold tracking-[-0.01em]">Drop to upload to {title}</span>
            {storage.text && onDataDisk ? (
              <span className="text-[15px] font-semibold text-fg-2">{storage.text} on the data disk</span>
            ) : null}
          </div>
        ) : null}
        {/* A right-click selects its item, Finder-style; the menu is the toolbar then, not both. */}
        {showSelectionBar && selectedEntries.length > 0 && !openFile && !showContextMenu ? (
          <SelectionBar
            entries={selectedEntries}
            isTrashView={isTrashView}
            onClear={() => dispatch({ type: "CLEAR_SELECTION" })}
            onDownload={() => actions.handleDownloadEntries(selectedEntries)}
            onMoveTo={() => dispatch({ type: "OPEN_TRANSFER_DIALOG", dialog: { operation: "move", entries: selectedEntries } })}
            onCopyTo={() => dispatch({ type: "OPEN_TRANSFER_DIALOG", dialog: { operation: "copy", entries: selectedEntries } })}
            onRename={() => selectedEntries[0] && actions.handleRenameEntry(selectedEntries[0])}
            onDelete={() => {
              void actions.handleMoveToTrash(selectedEntries);
            }}
            onRestore={() => {
              void actions.handleRestoreFromTrash(selectedEntries);
            }}
            onDeleteForever={() => actions.handleDeleteFromTrash(selectedEntries)}
          />
        ) : null}
        {uploadStopped ? (
          <UploadStopped
            name={uploadStopped.name}
            needsBytes={uploadStopped.needsBytes}
            freeBytes={uploadStopped.freeBytes}
            onFreeUp={
              onDataDisk
                ? () => {
                    setUploadStopped(null);
                    setFreeUpOpen(true);
                  }
                : undefined
            }
            onDismiss={() => setUploadStopped(null)}
          />
        ) : null}
        {formatting ? (
          <FormatDialog
            partition={formatting.partition}
            diskName={formatting.diskName}
            usedBytes={null}
            onClose={() => setFormatting(null)}
          />
        ) : null}
        {freeUpOpen ? (
          <FreeUpDialog
            space={space}
            onClose={() => setFreeUpOpen(false)}
            onShowPath={(segments) => {
              setFreeUpOpen(false);
              navigateToPath(segments);
            }}
          />
        ) : null}
        {statusNotice ? (
          <div
            role="status"
            className={cn(
              "animate-homeio-in pointer-events-none absolute inset-x-0 z-20 mx-auto w-max max-w-[calc(100%-2rem)] truncate rounded-full bg-inverse px-[18px] py-2.5 text-sm font-bold text-inverse-ink shadow-[0_18px_44px_rgba(0,0,0,0.3)]",
              selectedEntries.length > 0 && !openFile ? "bottom-[92px]" : "bottom-5",
            )}
          >
            {statusNotice}
          </div>
        ) : null}
      </div>
      )}
      {historyEntry && !openFile && !isTrashView && !activeDriveConnection && !isNetworkPage ? <FileHistoryPanel key={historyEntry.path} entry={historyEntry} onClose={() => setHistoryEntry(null)} onSettings={() => setHistorySettings(true)} /> : null}
      {historySettings ? <FileHistorySettingsDialog onClose={() => setHistorySettings(false)} /> : null}
      {openFile ? (
        <FileViewer
          entry={openFile.entry}
          viewer={openFileViewer}
          isLoading={fileContentIsLoading}
          isError={fileContentIsError}
          errorMessage={fileContentErrorMessage}
          assetUrl={buildAssetUrl}
          siblings={sortedEntries}
          folderLabel={["Data", ...normalizePathForDisplay(openFile.path.slice(0, -1))].join(" › ")}
          hasUnsavedChanges={hasUnsavedChanges}
          editor={{
            editorKey: openFileKey,
            language: openFileLanguage,
            content: openFileContent,
            canSave: canSaveOpenFile,
            saving: savePending,
            notice: editorNotice,
            onChange: (value) => {
              if (!openFileKey) return;
              dispatch({ type: "SET_FILE_DRAFT", key: openFileKey, value });
            },
            onSave: () => {
              void actions.handleSaveOpenFile();
            },
          }}
          onClose={() => {
            dispatch({ type: "CLOSE_FILE" });
            rootRef.current?.focus({ preventScroll: true });
          }}
          onOpen={navigateTo}
          onDownload={(entry) => actions.handleDownloadEntries([entry])}
          onTrash={(entry) => {
            void actions.handleMoveToTrash([entry]);
            dispatch({ type: "CLOSE_FILE" });
          }}
        />
      ) : null}
      <FileManagerDialogLayer
        onVersionHistory={(entry) => setHistoryEntry(entry)}
        clipboardState={clipboardState}
        contextShare={contextShare}
        createEntryDialog={createDialog}
        createPending={createFilePending || createFolderPending}
        fileInfoDialog={fileInfoDialog}
        isTrashView={isTrashView}
        pasteConflict={pasteConflict}
        pastePending={pastePending}
        renameDialog={renameDialog}
        renamePending={renamePending}
        showBackgroundContextMenu={showBackgroundContextMenu}
        showContextMenu={showContextMenu}
        showEmptyTrashConfirm={showEmptyTrashConfirm}
        confirmDeleteForever={confirmDeleteForever}
        canSelectAll={sortedEntries.length > 0}
        onCancelDeleteForever={() => dispatch({ type: "CANCEL_DELETE_FOREVER" })}
        onConfirmDeleteForever={(entries) => {
          void actions.confirmDeleteForever(entries);
        }}
        onEmptyTrash={actions.handleEmptyTrash}
        onSelectAll={onSelectAll}
        showGoogleDriveDialog={showGoogleDriveDialog}
        trashItemCount={trashItemCount}
        uploadPending={uploadPending}
        uploadProgress={uploadProgress}
        unzipPending={unzipPending}
        onCancelEmptyTrash={() => dispatch({ type: "HIDE_EMPTY_TRASH_CONFIRM" })}
        onCancelUpload={onCancelUpload}
        onChangeCreateEntryDialog={(value) => dispatch({ type: "UPDATE_CREATE_ENTRY_DIALOG", name: value, error: validateEntryName(value) })}
        onChangeRenameDialog={(value) => dispatch({ type: "UPDATE_RENAME_DIALOG", name: value, error: validateEntryName(value) })}
        onCloseBackgroundContextMenu={() => dispatch({ type: "HIDE_BACKGROUND_CONTEXT_MENU" })}
        onCloseContextMenu={() => dispatch({ type: "HIDE_CONTEXT_MENU" })}
        onCloseCreateEntryDialog={() => dispatch({ type: "CLOSE_CREATE_ENTRY_DIALOG" })}
        onCloseFileInfoDialog={() => dispatch({ type: "CLOSE_FILE_INFO_DIALOG" })}
        onCloseGoogleDriveDialog={() => dispatch({ type: "HIDE_GOOGLE_DRIVE_DIALOG" })}
        onCloseRenameDialog={() => dispatch({ type: "CLOSE_RENAME_DIALOG" })}
        onConfirmEmptyTrash={() => {
          void actions.confirmEmptyTrash();
        }}
        onConflictResolution={(choice, forRest) => {
          void actions.handleConflictResolution(choice, forRest);
        }}
        transferDialog={transferDialog}
        currentPath={currentPath}
        onCloseTransferDialog={() => dispatch({ type: "CLOSE_TRANSFER_DIALOG" })}
        onConfirmTransfer={(entries, operation, destinationPath) => {
          void actions.transferEntries(entries, operation, destinationPath);
        }}
        onCopyContextEntry={() => showContextMenu && actions.setClipboardFromEntries(showContextMenu.targets, "copy")}
        onCopyContextPath={() => showContextMenu && void actions.handleCopyEntryPath(showContextMenu.entry)}
        onCutContextEntry={() => showContextMenu && actions.setClipboardFromEntries(showContextMenu.targets, "move")}
        onDeleteForeverContextEntry={() => showContextMenu && actions.handleDeleteFromTrash(showContextMenu.targets)}
        onDownloadContextEntry={() => showContextMenu && actions.handleDownloadEntries(showContextMenu.targets)}
        onUnzipContextEntry={() => showContextMenu && void actions.handleUnzipEntry(showContextMenu.entry)}
        onGetInfoContextEntry={() => showContextMenu && void actions.handleGetInfo(showContextMenu.entry)}
        onMoveContextEntryToTrash={() => showContextMenu && void actions.handleMoveToTrash(showContextMenu.targets)}
        onOpenContextEntry={() => showContextMenu && navigateTo(showContextMenu.entry)}
        onOpenCreateEntryDialog={(kind) => dispatch({ type: "OPEN_CREATE_ENTRY_DIALOG", kind })}
        onPasteIntoBackground={() => {
          void actions.handlePasteToDestination(toFilePath(currentPath));
        }}
        onPasteIntoContextEntry={() => {
          if (!showContextMenu) return;
          void actions.handlePasteToDestination(
            showContextMenu.targets.length === 1 && showContextMenu.entry.type === "folder"
              ? showContextMenu.entry.path
              : toFilePath(currentPath),
          );
        }}
        onRenameContextEntry={() => showContextMenu && actions.handleRenameEntry(showContextMenu.entry)}
        onRestoreContextEntry={() => showContextMenu && void actions.handleRestoreFromTrash(showContextMenu.targets)}
        onSubmitCreateEntryDialog={() => {
          void actions.submitCreateEntryDialog();
        }}
        onSubmitRenameDialog={() => {
          void actions.submitRenameDialog();
        }}
        onToggleContextShare={() => {
          if (!showContextMenu) return;
          if (contextShare) {
            void actions.handleUnshareFolder(contextShare.id);
            return;
          }
          if (
            showContextMenu.entry.path === "Shared" ||
            showContextMenu.entry.path.startsWith("Shared/") ||
            showContextMenu.entry.path === "Network" ||
            showContextMenu.entry.path.startsWith("Network/")
          ) {
            return;
          }
          void actions.handleShareFolder(showContextMenu.entry);
        }}
      />
    </div>
  );
}

/** "12 folders · 40 files · 3 selected": what the folder holds, under its name. */
function describeFolder({
  clipboardDisplayName,
  clipboardOperation,
  counts,
  isGlobalSearchActive,
  selectedCount,
  totalEntriesCount,
  trash,
}: {
  clipboardDisplayName: string | null;
  clipboardOperation: "copy" | "move" | null;
  counts: { fileCount: number; folderCount: number };
  isGlobalSearchActive: boolean;
  selectedCount: number;
  totalEntriesCount: number;
  trash: { count: number; bytes: number | null } | null;
}) {
  const parts: string[] = [];
  if (trash) {
    parts.push(trash.count === 0 ? "Empty" : trash.count === 1 ? "1 item" : `${trash.count} items`);
    if (trash.count > 0 && trash.bytes) parts.push(formatFileSize(trash.bytes));
  } else if (isGlobalSearchActive) {
    parts.push(totalEntriesCount === 1 ? "1 result" : `${totalEntriesCount} results`);
  } else {
    const { folderCount, fileCount } = counts;
    if (folderCount > 0) parts.push(folderCount === 1 ? "1 folder" : `${folderCount} folders`);
    if (fileCount > 0) parts.push(fileCount === 1 ? "1 file" : `${fileCount} files`);
    if (parts.length === 0) parts.push("Empty");
  }
  if (selectedCount > 0) parts.push(`${selectedCount} selected`);
  if (clipboardDisplayName && clipboardOperation) {
    parts.push(`${clipboardDisplayName} ${clipboardOperation === "copy" ? "copied" : "cut"}, ready to paste`);
  }
  return parts.join(" · ");
}
