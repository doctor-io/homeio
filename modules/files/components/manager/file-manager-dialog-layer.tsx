"use client";

import { FileManagerBackgroundContextMenu, FileManagerContextMenu } from "@/modules/files/components/menus/file-manager-overlays";
import {
  CreateEntryDialog,
  DeleteForeverDialog,
  FileInfoDialogOverlay,
  RenameEntryDialog,
  UploadProgressDialog,
} from "@/modules/files/components/dialogs/file-manager-dialogs";
import { NetworkStorageDialog } from "@/modules/files/components/dialogs/network-storage-dialog";
import { GoogleDriveDialog } from "@/modules/files/components/dialogs/google-drive-dialog";
import { UsbStorageDialog } from "@/modules/files/components/dialogs/usb-storage-dialog";
import { ConflictDialog } from "@/modules/files/components/dialogs/conflict-dialog";
import { TransferDialog } from "@/modules/files/components/dialogs/transfer-dialog";
import type { ConflictChoice } from "@/modules/files/components/manager/file-manager-clipboard-actions";
import type { FileInfoResponse } from "@/lib/shared/contracts/files";
import type { FileEntry } from "@/modules/files/components/file-manager-presenters";
import type {
  ClipboardState,
  ContextMenuState,
  CreateEntryDialogState,
  PasteConflictState,
  RenameDialogState,
  TransferDialogState,
} from "@/modules/files/components/manager/file-manager-state";

type FileManagerDialogLayerProps = {
  clipboardState: ClipboardState | null;
  contextShare:
    | {
        id: string;
      }
    | undefined;
  createEntryDialog: CreateEntryDialogState | null;
  fileInfoDialog: FileInfoResponse | null;
  isTrashView: boolean;
  pasteConflict: PasteConflictState | null;
  pastePending: boolean;
  transferDialog: TransferDialogState | null;
  /** Where the transfer picker starts browsing. */
  currentPath: string[];
  renameDialog: RenameDialogState | null;
  showBackgroundContextMenu: { x: number; y: number } | null;
  showContextMenu: ContextMenuState | null;
  showEmptyTrashConfirm: boolean;
  confirmDeleteForever: FileEntry[] | null;
  canSelectAll: boolean;
  showNetworkDialog: boolean;
  showGoogleDriveDialog: boolean;
  showUsbDialog: boolean;
  trashItemCount: number;
  uploadPending: boolean;
  uploadProgress: { loaded: number; total: number } | null;
  unzipPending: boolean;
  createPending: boolean;
  renamePending: boolean;
  onCloseContextMenu: () => void;
  onCloseBackgroundContextMenu: () => void;
  onOpenCreateEntryDialog: (kind: "file" | "folder") => void;
  onCloseCreateEntryDialog: () => void;
  onChangeCreateEntryDialog: (value: string) => void;
  onSubmitCreateEntryDialog: () => void;
  onCloseRenameDialog: () => void;
  onChangeRenameDialog: (value: string) => void;
  onSubmitRenameDialog: () => void;
  onCancelEmptyTrash: () => void;
  onCancelUpload: () => void;
  onConfirmEmptyTrash: () => void;
  onCancelDeleteForever: () => void;
  onConfirmDeleteForever: (entries: FileEntry[]) => void;
  onEmptyTrash: () => void;
  onSelectAll: () => void;
  onCloseFileInfoDialog: () => void;
  onConflictResolution: (choice: ConflictChoice | "stop", forRest: boolean) => void;
  onCloseTransferDialog: () => void;
  onConfirmTransfer: (entries: FileEntry[], operation: "copy" | "move", destinationPath: string) => void;
  onCloseNetworkDialog: () => void;
  onCloseGoogleDriveDialog: () => void;
  onCloseUsbDialog: () => void;
  onNavigateToNetwork: () => void;
  onNavigateToUsb: (path: string[]) => void;
  onCopyContextEntry: () => void;
  onCopyContextPath: () => void;
  onCutContextEntry: () => void;
  onDeleteForeverContextEntry: () => void;
  onDownloadContextEntry: () => void;
  onUnzipContextEntry: () => void;
  onGetInfoContextEntry: () => void;
  onMoveContextEntryToTrash: () => void;
  onOpenContextEntry: () => void;
  onPasteIntoContextEntry: () => void;
  onPasteIntoBackground: () => void;
  onRenameContextEntry: () => void;
  onRestoreContextEntry: () => void;
  onToggleContextShare: () => void;
  onToggleContextStar: () => void;
};

export function FileManagerDialogLayer({
  canSelectAll,
  clipboardState,
  confirmDeleteForever,
  onCancelDeleteForever,
  onConfirmDeleteForever,
  onEmptyTrash,
  onSelectAll,
  contextShare,
  createEntryDialog,
  createPending,
  fileInfoDialog,
  isTrashView,
  onCancelEmptyTrash,
  onCancelUpload,
  onChangeCreateEntryDialog,
  onChangeRenameDialog,
  onCloseBackgroundContextMenu,
  onCloseContextMenu,
  onCloseCreateEntryDialog,
  onCloseFileInfoDialog,
  onCloseNetworkDialog,
  onCloseGoogleDriveDialog,
  onCloseUsbDialog,
  onCloseRenameDialog,
  onConfirmEmptyTrash,
  onConflictResolution,
  onCloseTransferDialog,
  onConfirmTransfer,
  transferDialog,
  currentPath,
  onCopyContextEntry,
  onCopyContextPath,
  onCutContextEntry,
  onDeleteForeverContextEntry,
  onDownloadContextEntry,
  onUnzipContextEntry,
  onGetInfoContextEntry,
  onMoveContextEntryToTrash,
  onNavigateToNetwork,
  onNavigateToUsb,
  onOpenContextEntry,
  onOpenCreateEntryDialog,
  onPasteIntoBackground,
  onPasteIntoContextEntry,
  onRenameContextEntry,
  onRestoreContextEntry,
  onSubmitCreateEntryDialog,
  onSubmitRenameDialog,
  onToggleContextShare,
  onToggleContextStar,
  pasteConflict,
  pastePending,
  renameDialog,
  renamePending,
  showBackgroundContextMenu,
  showContextMenu,
  showEmptyTrashConfirm,
  showNetworkDialog,
  showGoogleDriveDialog,
  showUsbDialog,
  trashItemCount,
  uploadPending,
  uploadProgress,
  unzipPending,
}: FileManagerDialogLayerProps) {
  return (
    <>
      {showContextMenu ? (
        <FileManagerContextMenu
          contextShareActive={Boolean(contextShare)}
          targets={showContextMenu.targets}
          isTrashView={isTrashView}
          pasteDisabled={!clipboardState || isTrashView || pastePending}
          x={showContextMenu.x}
          y={showContextMenu.y}
          onClose={onCloseContextMenu}
          onCopy={onCopyContextEntry}
          onCopyPath={onCopyContextPath}
          onCut={onCutContextEntry}
          onDeleteForever={onDeleteForeverContextEntry}
          onDownload={onDownloadContextEntry}
          onUnzip={onUnzipContextEntry}
          onGetInfo={onGetInfoContextEntry}
          onMoveToTrash={onMoveContextEntryToTrash}
          onOpen={onOpenContextEntry}
          onPaste={onPasteIntoContextEntry}
          onRename={onRenameContextEntry}
          onRestore={onRestoreContextEntry}
          onToggleShare={onToggleContextShare}
          onToggleStar={onToggleContextStar}
        />
      ) : null}

      {showBackgroundContextMenu ? (
        <FileManagerBackgroundContextMenu
          isTrashView={isTrashView}
          canSelectAll={canSelectAll}
          trashIsEmpty={trashItemCount === 0}
          pasteDisabled={!clipboardState || pastePending}
          x={showBackgroundContextMenu.x}
          y={showBackgroundContextMenu.y}
          onClose={onCloseBackgroundContextMenu}
          onEmptyTrash={onEmptyTrash}
          onSelectAll={onSelectAll}
          onNewFolder={() => onOpenCreateEntryDialog("folder")}
          onNewFile={() => onOpenCreateEntryDialog("file")}
          onPaste={onPasteIntoBackground}
        />
      ) : null}

      {createEntryDialog ? (
        <CreateEntryDialog
          dialog={createEntryDialog}
          isCreatePending={createPending}
          onClose={onCloseCreateEntryDialog}
          onDialogChange={onChangeCreateEntryDialog}
          onSubmit={onSubmitCreateEntryDialog}
        />
      ) : null}

      {renameDialog ? (
        <RenameEntryDialog
          dialog={renameDialog}
          isRenamePending={renamePending}
          onClose={onCloseRenameDialog}
          onDialogChange={onChangeRenameDialog}
          onSubmit={onSubmitRenameDialog}
        />
      ) : null}

      {showEmptyTrashConfirm ? (
        <DeleteForeverDialog
          title="Empty the Trash?"
          message={`${trashItemCount} item${trashItemCount === 1 ? " is" : "s are"} deleted for good. This cannot be undone.`}
          confirmLabel="Empty Trash"
          onCancel={onCancelEmptyTrash}
          onConfirm={onConfirmEmptyTrash}
        />
      ) : null}

      {confirmDeleteForever ? (
        <DeleteForeverDialog
          title={
            confirmDeleteForever.length === 1
              ? `Delete “${confirmDeleteForever[0].name}” for good?`
              : `Delete ${confirmDeleteForever.length} items for good?`
          }
          message={
            confirmDeleteForever.length === 1
              ? "It leaves the Trash and cannot be restored."
              : "They leave the Trash and cannot be restored."
          }
          confirmLabel="Delete for good"
          onCancel={onCancelDeleteForever}
          onConfirm={() => onConfirmDeleteForever(confirmDeleteForever)}
        />
      ) : null}

      {fileInfoDialog ? (
        <FileInfoDialogOverlay fileInfo={fileInfoDialog} onClose={onCloseFileInfoDialog} />
      ) : null}

      {uploadPending || uploadProgress ? (
        <UploadProgressDialog operation="upload" progress={uploadProgress} onCancel={onCancelUpload} />
      ) : unzipPending ? (
        <UploadProgressDialog operation="unzip" progress={null} />
      ) : null}

      {transferDialog ? (
        <TransferDialog
          entries={transferDialog.entries}
          initialOperation={transferDialog.operation}
          startPath={currentPath}
          onCancel={onCloseTransferDialog}
          onConfirm={(operation, destinationPath) => {
            onCloseTransferDialog();
            onConfirmTransfer(transferDialog.entries, operation, destinationPath);
          }}
        />
      ) : null}

      {pasteConflict ? (
        <ConflictDialog
          key={`${pasteConflict.job.destinationPath}:${pasteConflict.index}`}
          conflict={pasteConflict}
          onResolve={onConflictResolution}
        />
      ) : null}

      <NetworkStorageDialog
        isOpen={showNetworkDialog}
        onClose={onCloseNetworkDialog}
        onNavigateToNetwork={onNavigateToNetwork}
      />

      <GoogleDriveDialog
        isOpen={showGoogleDriveDialog}
        onClose={onCloseGoogleDriveDialog}
      />

      <UsbStorageDialog
        isOpen={showUsbDialog}
        onClose={onCloseUsbDialog}
        onNavigateToUsb={(path) => { onNavigateToUsb(path); onCloseUsbDialog(); }}
      />
    </>
  );
}
