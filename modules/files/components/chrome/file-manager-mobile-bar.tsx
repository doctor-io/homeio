"use client";

import {
  ArrowSortDown24Regular,
  ArrowSortUp24Regular,
  ArrowUpload24Regular,
  CheckmarkCircle24Regular,
  Checkmark24Regular,
  ClipboardPaste24Regular,
  Delete24Regular,
  DismissCircle16Filled,
  DocumentAdd24Regular,
  Eye24Regular,
  EyeOff24Regular,
  FolderAdd24Regular,
  Globe24Regular,
  Grid24Regular,
  MoreHorizontal24Filled,
  PanelLeft24Regular,
  Search20Regular,
  TextBulletListLtr24Regular,
} from "@fluentui/react-icons";
import { cn } from "@/lib/utils";
import { haptic } from "@/lib/client/native";
import { FILES_MENU_SHELL } from "@/modules/files/components/file-manager-surface";
import { Divider, MenuItem } from "@/modules/files/components/menus/file-manager-overlays";
import { useEffect, useRef, useState } from "react";

type SortBy = "name" | "modified" | "size";

const SORT_LABELS: Record<SortBy, string> = { name: "Name", modified: "Date Modified", size: "Size" };

/**
 * The handheld bar of Files, laid out like the iOS Files app: the locations
 * toggle, an always-visible search field and one "⋯" menu that holds
 * creation, paste, selection, view and sort.
 */
export function FileManagerMobileBar({
  canCreate,
  canEmptyTrash,
  canSelect,
  globalSearch,
  globalSearchIsFetching,
  includeHidden,
  isTrashView,
  localControls = true,
  locationsOpen,
  pasteDisabled,
  searchQuery,
  selecting,
  sortBy,
  sortDir,
  uploadPending,
  viewMode,
  onEmptyTrash,
  onNewFile,
  onNewFolder,
  onPaste,
  onSearchQueryChange,
  onSetSortBy,
  onSetViewMode,
  onToggleGlobalSearch,
  onToggleIncludeHidden,
  onToggleLocations,
  onToggleSelecting,
  onToggleSortDir,
  onUpload,
}: {
  canCreate: boolean;
  canEmptyTrash: boolean;
  canSelect: boolean;
  globalSearch: boolean;
  globalSearchIsFetching: boolean;
  includeHidden: boolean;
  isTrashView: boolean;
  /** False in a cloud view (Google Drive), which has its own controls. */
  localControls?: boolean;
  locationsOpen: boolean;
  pasteDisabled: boolean;
  searchQuery: string;
  selecting: boolean;
  sortBy: SortBy;
  sortDir: "asc" | "desc";
  uploadPending: boolean;
  viewMode: "grid" | "list";
  onEmptyTrash: () => void;
  onNewFile: () => void;
  onNewFolder: () => void;
  onPaste: () => void;
  onSearchQueryChange: (query: string) => void;
  onSetSortBy: (by: SortBy) => void;
  onSetViewMode: (mode: "grid" | "list") => void;
  onToggleGlobalSearch: () => void;
  onToggleIncludeHidden: () => void;
  onToggleLocations: () => void;
  onToggleSelecting: () => void;
  onToggleSortDir: () => void;
  onUpload: (files: File[]) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuMaxHeight, setMenuMaxHeight] = useState<number | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [menuOpen]);

  const run = (action: () => void) => () => {
    action();
    setMenuOpen(false);
  };

  return (
    <div className="files-mobile-bar flex shrink-0 items-center gap-1.5 px-[var(--mobile-gutter)] pb-2 pt-1">
      <button
        type="button"
        onClick={onToggleLocations}
        aria-label={locationsOpen ? "Close locations" : "Locations"}
        aria-expanded={locationsOpen}
        aria-controls="file-locations"
        className={cn("files-locations-toggle files-bar-button", locationsOpen && "bg-primary/15")}
      >
        <PanelLeft24Regular aria-hidden="true" />
      </button>

      {localControls ? (
      <label className="files-search relative flex min-w-0 flex-1 items-center">
        <Search20Regular aria-hidden="true" className={cn("pointer-events-none absolute left-2.5 size-5 text-muted-foreground", globalSearchIsFetching && "animate-pulse text-primary")} />
        <input
          type="search"
          aria-label="Search files"
          enterKeyHint="search"
          value={searchQuery}
          onChange={(event) => onSearchQueryChange(event.target.value)}
          placeholder={globalSearch ? "Search everywhere" : "Search"}
          className="h-9 w-full min-w-0 rounded-[10px] bg-foreground/[0.07] pl-9 pr-16 text-[17px] text-foreground outline-none placeholder:text-muted-foreground focus:bg-foreground/[0.09] [&::-webkit-search-cancel-button]:hidden"
        />
        {searchQuery && (
          <button type="button" aria-label="Clear search" onClick={() => onSearchQueryChange("")} className="absolute right-9 inline-flex size-7 items-center justify-center text-muted-foreground/70">
            <DismissCircle16Filled aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          onClick={onToggleGlobalSearch}
          aria-pressed={globalSearch}
          aria-label={globalSearch ? "Search this folder" : "Search everywhere"}
          className={cn("absolute right-1 inline-flex size-7 items-center justify-center rounded-md", globalSearch ? "text-[var(--mobile-accent-text)]" : "text-muted-foreground")}
        >
          <Globe24Regular aria-hidden="true" className="size-[18px]" />
        </button>
      </label>

      ) : (
        <span className="min-w-0 flex-1" />
      )}

      {!localControls ? null : selecting ? (
        <button type="button" onClick={onToggleSelecting} className="files-bar-text">Done</button>
      ) : (
        <div
          ref={menuRef}
          className="relative"
          // Escape from inside the menu, or Android Back (sent to the menu
          // when it is the top overlay), closes only the menu: stopping it
          // here keeps the selection and search underneath unchanged, and a
          // dialog above the menu still gets its own Escape.
          onKeyDown={(event) => {
            if (!menuOpen || event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            setMenuOpen(false);
          }}
        >
          <button
            type="button"
            aria-label="More"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(event) => {
              // Keep the menu inside the Files area, so on a short screen it
              // scrolls instead of running past the window.
              const area = event.currentTarget.closest(".files-root")?.getBoundingClientRect();
              const button = event.currentTarget.getBoundingClientRect();
              setMenuMaxHeight(area ? Math.max(160, area.bottom - button.bottom - 14) : null);
              setMenuOpen((open) => !open);
              haptic("selection");
            }}
            className={cn("files-bar-button files-more-button", menuOpen && "bg-primary/15")}
          >
            <MoreHorizontal24Filled aria-hidden="true" />
          </button>
          {menuOpen && (
            <div className="menu-shadow absolute right-0 top-full z-[200] mt-1.5">
            <div
              role="menu"
              data-mobile-overlay=""
              style={{ ["--ios-menu-origin" as string]: "top right", maxHeight: menuMaxHeight ?? undefined }}
              className={cn("ios-menu max-h-[min(70dvh,32rem)] w-60 overflow-y-auto py-1.5", FILES_MENU_SHELL)}
            >
              {canCreate && (
                <>
                  <MenuItem icon={<FolderAdd24Regular className="size-3.5" />} label="New Folder" onClick={run(onNewFolder)} />
                  <MenuItem icon={<DocumentAdd24Regular className="size-3.5" />} label="New File" onClick={run(onNewFile)} />
                  <MenuItem icon={<ArrowUpload24Regular className="size-3.5" />} label={uploadPending ? "Uploading…" : "Upload Files"} disabled={uploadPending} onClick={() => { uploadRef.current?.click(); setMenuOpen(false); }} />
                  <MenuItem icon={<ClipboardPaste24Regular className="size-3.5" />} label="Paste" disabled={pasteDisabled} onClick={run(onPaste)} />
                  <Divider />
                </>
              )}
              {canSelect && <MenuItem icon={<CheckmarkCircle24Regular className="size-3.5" />} label="Select" onClick={run(onToggleSelecting)} />}
              <MenuItem
                icon={viewMode === "grid" ? <TextBulletListLtr24Regular className="size-3.5" /> : <Grid24Regular className="size-3.5" />}
                label={viewMode === "grid" ? "View as List" : "View as Icons"}
                onClick={run(() => onSetViewMode(viewMode === "grid" ? "list" : "grid"))}
              />
              <Divider />
              {(Object.keys(SORT_LABELS) as SortBy[]).map((by) => (
                <MenuItem
                  key={by}
                  icon={sortBy === by ? <Checkmark24Regular className="size-3.5" /> : <span className="size-3.5" />}
                  label={SORT_LABELS[by]}
                  onClick={() => onSetSortBy(by)}
                />
              ))}
              <MenuItem
                icon={sortDir === "asc" ? <ArrowSortUp24Regular className="size-3.5" /> : <ArrowSortDown24Regular className="size-3.5" />}
                label={sortDir === "asc" ? "Ascending" : "Descending"}
                onClick={onToggleSortDir}
              />
              <Divider />
              <MenuItem
                icon={includeHidden ? <EyeOff24Regular className="size-3.5" /> : <Eye24Regular className="size-3.5" />}
                label={includeHidden ? "Hide Hidden Files" : "Show Hidden Files"}
                onClick={run(onToggleIncludeHidden)}
              />
              {isTrashView && (
                <MenuItem icon={<Delete24Regular className="size-3.5" />} label="Empty Trash" danger disabled={!canEmptyTrash} onClick={run(onEmptyTrash)} />
              )}
            </div>
            </div>
          )}
          <input
            ref={uploadRef}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              onUpload(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
        </div>
      )}
    </div>
  );
}
