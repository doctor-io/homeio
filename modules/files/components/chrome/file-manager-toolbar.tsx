"use client";

import {
  ChevronDownIcon,
  FileUp,
  FolderUp,
  Globe,
  Loader2,
  PanelLeftIcon,
  Search,
  Upload,
  X,
} from "@/components/icons/platform-icons";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useEffect, useRef, useState, type ChangeEvent, type ReactNode, type RefObject } from "react";

type SortBy = "name" | "modified" | "size";

// The folder header from the canvas ("Browse"): where you are in small type,
// the folder's name large, what it holds underneath, and three controls.

type ToolbarProps = {
  /** Narrow panels hide the places list, so the header carries the way to it. */
  onOpenSidebar?: () => void;
  onOpenHistorySettings?: () => void;
  /** Path segments as shown, and the name of the root. */
  currentPathForDisplay: string[];
  currentPath: string[];
  rootLabel: string;
  /** False for places that are not folders of Data (Trash). */
  showPath?: boolean;
  /** Large title: the folder's name, or the view's (Trash). */
  title: string;
  /** Line under the title: counts, selection, clipboard. */
  subtitle: ReactNode;
  globalSearch: boolean;
  globalSearchIsFetching: boolean;
  includeHidden: boolean;
  canUpload: boolean;
  searchQuery: string;
  sortBy: SortBy;
  sortDir: "asc" | "desc";
  uploadFilesPending: boolean;
  uploadInputRef: RefObject<HTMLInputElement | null>;
  viewMode: "grid" | "list";
  onNavigateToPath: (path: string[]) => void;
  onSearchQueryChange: (value: string) => void;
  onSetSortBy: (by: SortBy) => void;
  onSetViewMode: (mode: "grid" | "list") => void;
  onToggleGlobalSearch: () => void;
  onToggleIncludeHidden: () => void;
  onToggleSortDir: () => void;
  onUploadInputChange: (files: File[]) => void;
};

const ROUND =
  "flex size-11 shrink-0 items-center justify-center rounded-full bg-surface text-fg shadow-[var(--shadow-hairline)] transition-colors hover:bg-surface-2 data-[state=open]:bg-surface-2";

const SORT_LABELS: Record<SortBy, string> = {
  name: "Name",
  modified: "Date modified",
  size: "Size",
};

function SortViewIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <path d="M4 7h16M7 12h10M10 17h4" />
    </svg>
  );
}

export function FileManagerToolbar({
  onOpenSidebar,
  onOpenHistorySettings,
  currentPath,
  currentPathForDisplay,
  rootLabel,
  showPath = true,
  title,
  subtitle,
  globalSearch,
  globalSearchIsFetching,
  includeHidden,
  canUpload,
  searchQuery,
  sortBy,
  sortDir,
  uploadFilesPending,
  uploadInputRef,
  viewMode,
  onNavigateToPath,
  onSearchQueryChange,
  onSetSortBy,
  onSetViewMode,
  onToggleGlobalSearch,
  onToggleIncludeHidden,
  onToggleSortDir,
  onUploadInputChange,
}: ToolbarProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const setFolderInput = (input: HTMLInputElement | null) => {
    folderInputRef.current = input;
    input?.setAttribute("webkitdirectory", "");
  };
  const pickUploads = (event: ChangeEvent<HTMLInputElement>) => {
    onUploadInputChange(Array.from(event.target.files ?? []));
    event.target.value = "";
  };
  const searchRef = useRef<HTMLInputElement>(null);
  const showSearch = searchOpen || searchQuery.length > 0;

  useEffect(() => {
    if (searchOpen) searchRef.current?.focus();
  }, [searchOpen]);

  // Every ancestor of the current folder, the root first.
  const crumbs = showPath && currentPath.length > 0
    ? [
        { label: rootLabel, path: [] as string[] },
        ...currentPath.slice(0, -1).map((segment, index) => ({
          label: currentPathForDisplay[index] ?? segment,
          path: currentPath.slice(0, index + 1),
        })),
      ]
    : [];

  return (
    <div className="flex items-end gap-2.5">
      {/* Only while the places list is hidden — see @container/files. */}
      <button
        type="button"
        onClick={onOpenSidebar}
        aria-label="Show places"
        title="Show places"
        className={cn(ROUND, "self-center @2xl/files:hidden")}
      >
        <PanelLeftIcon className="size-[18px]" />
      </button>

      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {crumbs.length > 0 ? (
          <nav aria-label="File path" className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold text-fg-2">
            {crumbs.map((crumb, index) => (
              <span key={crumb.path.join("/") || "root"} className="flex min-w-0 items-center gap-1.5">
                {index > 0 ? <span aria-hidden="true">›</span> : null}
                <button
                  type="button"
                  onClick={() => onNavigateToPath(crumb.path)}
                  className="max-w-40 truncate rounded-md hover:text-fg hover:underline"
                >
                  {crumb.label}
                </button>
              </span>
            ))}
          </nav>
        ) : null}
        <h1 className="truncate text-[32px] leading-tight font-extrabold tracking-[-0.02em] text-fg">{title}</h1>
        <span className="truncate text-sm font-semibold text-fg-2">{subtitle}</span>
      </div>

      {showSearch ? (
        <div className="relative flex h-11 w-60 min-w-0 shrink items-center rounded-full bg-surface shadow-[var(--shadow-hairline)]">
          {globalSearchIsFetching ? (
            <Loader2 className="absolute left-3.5 size-4 animate-spin text-accent-ink" />
          ) : (
            <Search className="absolute left-3.5 size-4 text-fg-2" />
          )}
          <input
            ref={searchRef}
            type="text"
            value={searchQuery}
            onChange={(event) => onSearchQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                onSearchQueryChange("");
                setSearchOpen(false);
              }
            }}
            placeholder={globalSearch ? "Search everywhere" : "Search this folder"}
            aria-label={globalSearch ? "Search everywhere" : "Search this folder"}
            className="h-full w-full min-w-0 rounded-full bg-transparent pr-[4.5rem] pl-10 text-sm font-semibold text-fg outline-none placeholder:text-fg-3"
          />
          <button
            type="button"
            onClick={onToggleGlobalSearch}
            aria-label={globalSearch ? "Search this folder only" : "Search everywhere"}
            aria-pressed={globalSearch}
            title={globalSearch ? "Search this folder only" : "Search everywhere"}
            className={cn(
              "absolute right-9 flex size-7 items-center justify-center rounded-full transition-colors",
              globalSearch ? "bg-accent-soft text-accent-ink" : "text-fg-2 hover:bg-hover",
            )}
          >
            <Globe className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              onSearchQueryChange("");
              setSearchOpen(false);
            }}
            aria-label="Close search"
            className="absolute right-1.5 flex size-7 items-center justify-center rounded-full text-fg-2 hover:bg-hover"
          >
            <X className="size-3.5" />
          </button>
        </div>
      ) : (
        <button type="button" aria-label="Search" title="Search" onClick={() => setSearchOpen(true)} className={ROUND}>
          <Search className="size-[18px]" />
        </button>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label="Sort and view" title="Sort and view" className={ROUND}>
            <SortViewIcon />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel>View</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={viewMode} onValueChange={(value) => onSetViewMode(value as "grid" | "list")}>
            <DropdownMenuRadioItem value="grid">Icons</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="list">List</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>Sort by</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={sortBy} onValueChange={(value) => onSetSortBy(value as SortBy)}>
            {(Object.keys(SORT_LABELS) as SortBy[]).map((key) => (
              <DropdownMenuRadioItem key={key} value={key}>
                {SORT_LABELS[key]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem checked={sortDir === "desc"} onCheckedChange={onToggleSortDir}>
            Descending order
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem checked={includeHidden} onCheckedChange={onToggleIncludeHidden}>
            Show hidden files
          </DropdownMenuCheckboxItem>
          {onOpenHistorySettings ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onOpenHistorySettings}>Version history</DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      {canUpload ? (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                disabled={uploadFilesPending}
                aria-label="Upload"
                className="flex h-11 shrink-0 items-center gap-2 rounded-full bg-accent-fill px-5 text-[15px] font-bold text-white transition-[filter] hover:brightness-110 disabled:opacity-60"
              >
                {uploadFilesPending ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
                <span className="hidden @3xl/files:inline">Upload</span>
                <ChevronDownIcon className="-mr-1 size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-[300px] p-1.5">
              <UploadMenuItem icon={<FileUp className="size-[18px]" />} title="Upload files" detail="One or more files" onSelect={() => uploadInputRef.current?.click()} />
              <UploadMenuItem icon={<FolderUp className="size-[18px]" />} title="Upload folder" detail="With everything inside it" onSelect={() => folderInputRef.current?.click()} />
              <DropdownMenuSeparator />
              <p className="px-3 pt-1.5 pb-2 text-[13px] font-semibold text-fg-2">You can also drop files and folders on the window.</p>
            </DropdownMenuContent>
          </DropdownMenu>
          <input ref={uploadInputRef} type="file" multiple className="hidden" onChange={pickUploads} />
          {/* webkitdirectory isn't in React's input types; every current browser supports it. */}
          <input ref={setFolderInput} type="file" multiple className="hidden" onChange={pickUploads} />
        </>
      ) : null}
    </div>
  );
}

function UploadMenuItem({ icon, title, detail, onSelect }: { icon: ReactNode; title: string; detail: string; onSelect: () => void }) {
  return (
    <DropdownMenuItem onSelect={onSelect} className="h-[60px] gap-3 rounded-2xl px-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent-ink">{icon}</span>
      <span className="flex flex-col gap-0.5">
        <span className="text-[15px] font-bold">{title}</span>
        <span className="text-[13px] font-medium text-fg-2">{detail}</span>
      </span>
    </DropdownMenuItem>
  );
}
