"use client";

import { FolderOpen, Loader2 } from "@/components/icons/platform-icons";
import { HomeioIcon } from "@/components/icons/homeio-icon";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  FileGrid,
  FileList,
  LoadMoreBanner,
} from "@/modules/files/components/content/file-manager-entry-views";
import { OpenFileDialog } from "@/modules/files/components/content/file-manager-open-file-dialog";
import type { FileEntry } from "@/modules/files/components/file-manager-presenters";
import type { FileReadResponse } from "@/lib/shared/contracts/files";
import type { DragEventHandler, MouseEvent, SetStateAction } from "react";
import { useMarquee } from "@/modules/files/components/content/use-marquee";

type FileManagerFileAreaProps = {
  canSaveOpenFile: boolean;
  directoryErrorMessage: string;
  directoryIsError: boolean;
  directoryIsLoading: boolean;
  editorNotice: string | null;
  fileContentErrorMessage: string;
  fileContentIsError: boolean;
  fileContentIsLoading: boolean;
  globalSearchIsFetching: boolean;
  hasMoreSearchResults: boolean;
  hasUnsavedChanges: boolean;
  isGlobalSearchActive: boolean;
  isStarredView: boolean;
  isTrashView: boolean;
  openFile: { entry: FileEntry } | null;
  openFileAssetUrl: string;
  openFileBadgeLabel: string;
  openFileContent: string;
  openFileKey: string | null;
  openFileLanguage: string;
  openFileViewer: FileReadResponse | null;
  showSaveOpenFile: boolean;
  pendingEntryPath: string | null;
  searchQuery: string;
  /** Selected entry paths. */
  selectedFiles: ReadonlySet<string>;
  sortedEntries: FileEntry[];
  totalEntriesCount: number;
  viewMode: "grid" | "list";
  /** Trash only: the banner's button, and Restore on each row. */
  onEmptyTrash?: () => void;
  onRestoreEntry?: (entry: FileEntry) => void;
  emptyTrashDisabled?: boolean;
  onBackgroundContextMenu: (event: MouseEvent) => void;
  /** A press on empty space: clears the selection unless a modifier is held. */
  onBackgroundClick: (additive: boolean) => void;
  onMarqueeStart: (additive: boolean) => void;
  /** Paths under the rubber band, in display order. */
  onMarqueeChange: (paths: string[], additive: boolean) => void;
  onChangeOpenFileDraft: (value: SetStateAction<string>) => void;
  onCloseOpenFile: () => void;
  onDragLeave: DragEventHandler<HTMLDivElement>;
  onDragOver: DragEventHandler<HTMLDivElement>;
  onDrop: DragEventHandler<HTMLDivElement>;
  onEntryClick: (event: MouseEvent, entry: FileEntry) => void;
  onEntryContextMenu: (event: MouseEvent, entry: FileEntry) => void;
  onLoadMoreSearch: () => void;
  onOpenEntry: (entry: FileEntry) => void;
  onSaveOpenFile: () => void;
};

export function FileManagerFileArea({
  canSaveOpenFile,
  directoryErrorMessage,
  directoryIsError,
  directoryIsLoading,
  editorNotice,
  fileContentErrorMessage,
  fileContentIsError,
  fileContentIsLoading,
  globalSearchIsFetching,
  hasMoreSearchResults,
  hasUnsavedChanges,
  isGlobalSearchActive,
  isStarredView,
  isTrashView,
  onBackgroundClick,
  onBackgroundContextMenu,
  onMarqueeChange,
  onMarqueeStart,
  onChangeOpenFileDraft,
  onCloseOpenFile,
  onDragLeave,
  onDragOver,
  onDrop,
  onEntryClick,
  onEntryContextMenu,
  onLoadMoreSearch,
  onOpenEntry,
  onSaveOpenFile,
  openFile,
  openFileAssetUrl,
  openFileBadgeLabel,
  openFileContent,
  openFileKey,
  openFileLanguage,
  openFileViewer,
  showSaveOpenFile,
  pendingEntryPath,
  searchQuery,
  selectedFiles,
  sortedEntries,
  totalEntriesCount,
  viewMode,
  onEmptyTrash,
  onRestoreEntry,
  emptyTrashDisabled,
}: FileManagerFileAreaProps) {
  const { containerRef, onPointerDown, band } = useMarquee<HTMLDivElement>({
    enabled: !openFile,
    onStart: onMarqueeStart,
    onChange: onMarqueeChange,
    onBackgroundClick,
  });

  return (
    <div
      ref={containerRef}
      className="relative flex flex-1 flex-col overflow-y-auto px-[22px] pt-4 pb-24 select-none"
      onPointerDown={onPointerDown}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onContextMenu={!openFile && !isStarredView ? onBackgroundContextMenu : undefined}
    >
      {band ? (
        <div
          aria-hidden
          className="pointer-events-none absolute z-20 rounded-md border border-accent-fill/70 bg-accent-fill/12"
          style={band}
        />
      ) : null}

      {isTrashView && onEmptyTrash ? (
        <div className="mb-4 flex shrink-0 items-center gap-3 rounded-[18px] bg-surface px-3.5 py-3 shadow-[var(--shadow-hairline)]">
          <HomeioIcon name="trash" size={30} />
          <span className="min-w-0 flex-1 text-sm font-semibold text-fg-2">
            Items stay here until you empty the Trash. Restoring puts them back where they were.
          </span>
          <button
            type="button"
            onClick={onEmptyTrash}
            disabled={emptyTrashDisabled}
            className="h-9 shrink-0 rounded-full bg-danger-fill px-3.5 text-[13px] font-extrabold whitespace-nowrap text-white transition-[filter] hover:brightness-110 disabled:opacity-50"
          >
            Empty Trash
          </button>
        </div>
      ) : null}

      {renderBrowserState({
        directoryErrorMessage,
        directoryIsError,
        directoryIsLoading,
        globalSearchIsFetching,
        hasMoreSearchResults,
        isGlobalSearchActive,
        isTrashView,
        onEntryClick,
        onEntryContextMenu,
        onLoadMoreSearch,
        onOpenEntry,
        onRestoreEntry,
        pendingEntryPath,
        searchQuery,
        selectedFiles,
        sortedEntries,
        totalEntriesCount,
        viewMode: isTrashView ? "list" : viewMode,
      })}

      {openFile ? (
        <OpenFileDialog
          canSaveOpenFile={canSaveOpenFile}
          editorNotice={editorNotice}
          fileContentErrorMessage={fileContentErrorMessage}
          fileContentIsError={fileContentIsError}
          fileContentIsLoading={fileContentIsLoading}
          hasUnsavedChanges={hasUnsavedChanges}
          onChangeOpenFileDraft={onChangeOpenFileDraft}
          onClose={onCloseOpenFile}
          onSave={onSaveOpenFile}
          openFile={openFile}
          openFileAssetUrl={openFileAssetUrl}
          openFileBadgeLabel={openFileBadgeLabel}
          openFileContent={openFileContent}
          openFileKey={openFileKey}
          openFileLanguage={openFileLanguage}
          openFileViewer={openFileViewer}
          showSaveOpenFile={showSaveOpenFile}
        />
      ) : null}
    </div>
  );
}

function renderBrowserState({
  directoryErrorMessage,
  directoryIsError,
  directoryIsLoading,
  globalSearchIsFetching,
  hasMoreSearchResults,
  isGlobalSearchActive,
  isTrashView,
  onEntryClick,
  onEntryContextMenu,
  onLoadMoreSearch,
  onOpenEntry,
  onRestoreEntry,
  pendingEntryPath,
  searchQuery,
  selectedFiles,
  sortedEntries,
  totalEntriesCount,
  viewMode,
}: Omit<
  FileManagerFileAreaProps,
  | "canSaveOpenFile"
  | "editorNotice"
  | "fileContentErrorMessage"
  | "fileContentIsError"
  | "fileContentIsLoading"
  | "hasUnsavedChanges"
  | "isStarredView"
  | "openFile"
  | "openFileAssetUrl"
  | "openFileBadgeLabel"
  | "openFileContent"
  | "openFileKey"
  | "openFileLanguage"
  | "openFileViewer"
  | "showSaveOpenFile"
  | "onBackgroundContextMenu"
  | "onBackgroundClick"
  | "onMarqueeChange"
  | "onMarqueeStart"
  | "onChangeOpenFileDraft"
  | "onCloseOpenFile"
  | "onDragLeave"
  | "onDragOver"
  | "onDrop"
  | "onSaveOpenFile"
  | "onEmptyTrash"
  | "emptyTrashDisabled"
>) {
  if (directoryIsLoading) {
    return (
      <Empty className="border-0 gap-4">
        <EmptyMedia>
          <FolderOpen className="size-12 text-muted-foreground/30" />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle className="text-sm font-normal text-muted-foreground">
            Loading files...
          </EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }

  if (directoryIsError) {
    return (
      <Empty className="border-0 gap-4">
        <EmptyMedia>
          <FolderOpen className="size-12 text-status-red/50" />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle className="text-sm font-normal text-status-red">
            {directoryErrorMessage}
          </EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }

  if (sortedEntries.length === 0) {
    return (
      <Empty className="border-0 gap-4">
        <EmptyMedia>
          {isGlobalSearchActive && globalSearchIsFetching ? (
            <Loader2 className="size-10 animate-spin text-muted-foreground/40" />
          ) : (
            <FolderOpen className="size-12 text-muted-foreground/30" />
          )}
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle className="text-sm font-normal text-muted-foreground">
            {isGlobalSearchActive
              ? globalSearchIsFetching
                ? "Searching..."
                : "No results found"
              : searchQuery
                ? "No matching files found"
                : "This folder is empty"}
          </EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }

  const browser =
    viewMode === "grid" ? (
      <FileGrid
        entries={sortedEntries}
        pendingEntryPath={pendingEntryPath}
        selectedFiles={selectedFiles}
        titleFromPath={isGlobalSearchActive}
        onEntryClick={onEntryClick}
        onEntryContextMenu={onEntryContextMenu}
        onOpenEntry={onOpenEntry}
      />
    ) : (
      <FileList
        entries={sortedEntries}
        isGlobalSearchActive={isGlobalSearchActive}
        isTrashView={isTrashView}
        pendingEntryPath={pendingEntryPath}
        selectedFiles={selectedFiles}
        onEntryClick={onEntryClick}
        onEntryContextMenu={onEntryContextMenu}
        onOpenEntry={onOpenEntry}
        onRestoreEntry={onRestoreEntry}
      />
    );

  return (
    <>
      {browser}
      {hasMoreSearchResults ? (
        <LoadMoreBanner
          shown={sortedEntries.length}
          total={totalEntriesCount}
          onLoadMore={onLoadMoreSearch}
        />
      ) : null}
    </>
  );
}
