"use client";

import type { FileEntry } from "@/modules/files/components/file-manager-presenters";
import { cn } from "@/lib/utils";
import { historyFolder } from "@/lib/shared/contracts/file-history";
import { History } from "lucide-react";
import { canBeFavorite } from "@/modules/files/lib/favorite-drag";
import { useFavoriteFolders } from "@/modules/files/hooks/useFiles";
import {
  ArrowUp,
  CheckCircle2,
  ClipboardPaste,
  Copy,
  Download,
  FileArchive,
  FileText,
  FolderOpen,
  Info,
  Link2,
  MinusCircle,
  Scissors,
  Share2,
  Star,
  Trash2,
  Users,
} from "@/components/icons/platform-icons";
import type { ReactNode } from "react";

// Context menus from the Kit ("Context menu" on the "10 · Building blocks"
// board). The item menu is built from what it acts on: one item, several, or
// items in the Trash.

/** The click point is a guess at where the menu fits; once it is drawn, lift it so its real height stays inside the window. */
function fitInParent(menu: HTMLDivElement | null) {
  const parent = menu?.offsetParent as HTMLElement | null;
  if (!menu || !parent) return;
  const overflow = menu.offsetTop + menu.offsetHeight - (parent.clientHeight - 8);
  if (overflow > 0) menu.style.top = `${Math.max(8, menu.offsetTop - overflow)}px`;
}

const MENU =
  "homeio-anim-pop absolute z-[200] min-w-56 rounded-[22px] border border-glass-edge bg-glass-strong p-2 font-sans text-fg shadow-[0_20px_50px_rgba(40,24,8,0.2)] backdrop-blur-[30px] dark:shadow-[0_20px_50px_rgba(0,0,0,0.45)]";

/** "⌘C" on a Mac, "Ctrl C" elsewhere. Menus only render after a click, so
 *  navigator is always there. */
function mod(key: string) {
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  return isMac ? `⌘${key}` : `Ctrl ${key}`;
}

function plural(count: number, word: string) {
  return count === 1 ? word : `${count} items`;
}

export function FileManagerContextMenu({
  contextShareActive,
  targets,
  isTrashView,
  onClose,
  onCopy,
  onCopyPath,
  onCut,
  onDeleteForever,
  onDownload,
  onGetInfo,
  onMoveToTrash,
  onOpen,
  onPaste,
  onRename,
  onVersionHistory,
  onRestore,
  onShareLink,
  onToggleShare,
  onUnzip,
  pasteDisabled,
  x,
  y,
}: {
  contextShareActive: boolean;
  /** What the menu acts on, in display order. */
  targets: FileEntry[];
  isTrashView: boolean;
  pasteDisabled: boolean;
  x: number;
  y: number;
  onClose: () => void;
  onCopy: () => void;
  onCopyPath: () => void;
  onCut: () => void;
  onDeleteForever: () => void;
  onDownload: () => void;
  onGetInfo: () => void;
  onMoveToTrash: () => void;
  onOpen: () => void;
  onPaste: () => void;
  onRename: () => void;
  onVersionHistory?: (entry: FileEntry) => void;
  onRestore: () => void;
  onShareLink: () => void;
  onToggleShare: () => void;
  onUnzip: () => void;
}) {
  const count = targets.length;
  const single = count === 1 ? targets[0] : null;
  const favorites = useFavoriteFolders();
  const favoritePaths = targets.every(canBeFavorite) ? targets.map((target) => target.path) : [];
  const allFavorites = favoritePaths.length > 0 && favoritePaths.every(favorites.has);
  const run = (action: () => void) => () => {
    action();
    onClose();
  };

  if (isTrashView) {
    return (
      <div role="menu" aria-label="Trash item actions" data-state="open" ref={fitInParent} className={MENU} style={{ left: x, top: y }} onClick={(e) => e.stopPropagation()}>
        <MenuLabel>{single ? single.name : `${count} items in Trash`}</MenuLabel>
        <MenuItem icon={<ArrowUp />} label={count === 1 ? "Restore" : `Restore ${count} items`} onClick={run(onRestore)} />
        {single ? <MenuItem icon={<Info />} label="Get info" onClick={run(onGetInfo)} /> : null}
        <Divider />
        <MenuItem icon={<Trash2 />} label={count === 1 ? "Delete for good" : `Delete ${count} items for good`} danger onClick={run(onDeleteForever)} />
      </div>
    );
  }

  return (
    <div role="menu" aria-label={single ? `Actions for ${single.name}` : `Actions for ${count} items`} data-state="open" ref={fitInParent} className={MENU} style={{ left: x, top: y }} onClick={(e) => e.stopPropagation()}>
      {single ? (
        <>
          <MenuItem icon={<FolderOpen />} label="Open" shortcut="Enter" onClick={run(onOpen)} />
          <MenuItem icon={<Info />} label="Get info" onClick={run(onGetInfo)} />
          {onVersionHistory && single.type === "file" && historyFolder(single.path) ? <MenuItem icon={<History />} label="Version history" onClick={run(() => onVersionHistory(single))} /> : null}
          <MenuItem icon={<Link2 />} label="Copy path" onClick={run(onCopyPath)} />
          <MenuItem icon={<FileText />} label="Rename" shortcut="F2" onClick={run(onRename)} />
        </>
      ) : (
        <MenuLabel>{count} items selected</MenuLabel>
      )}

      <Divider />

      <MenuItem icon={<Copy />} label="Copy" shortcut={mod("C")} onClick={run(onCopy)} />
      <MenuItem icon={<Scissors />} label="Cut" shortcut={mod("X")} onClick={run(onCut)} />
      <MenuItem icon={<ClipboardPaste />} label={single?.type === "folder" ? "Paste into folder" : "Paste"} disabled={pasteDisabled} onClick={run(onPaste)} />

      <Divider />

      {favoritePaths.length > 0 ? (
        <MenuItem
          icon={<Star />}
          label={allFavorites ? "Remove from Favorites" : "Add to Favorites"}
          onClick={run(() => (allFavorites ? favorites.remove(favoritePaths) : favorites.place(favoritePaths)))}
        />
      ) : null}
      <MenuItem
        icon={<Download />}
        label={single ? (single.type === "folder" ? "Download as zip" : "Download") : `Download ${plural(count, "item")}`}
        onClick={run(onDownload)}
      />
      {single?.type === "file" && single.ext === "zip" ? <MenuItem icon={<FileArchive />} label="Unzip here" onClick={run(onUnzip)} /> : null}
      {single?.type === "file" ? <MenuItem icon={<Share2 />} label="Share a link…" onClick={run(onShareLink)} /> : null}
      {single?.type === "folder" ? (
        <MenuItem icon={<Users />} label={contextShareActive ? "Stop sharing on the network" : "Share on the network"} onClick={run(onToggleShare)} />
      ) : null}

      <Divider />

      <MenuItem
        icon={<Trash2 />}
        label={count === 1 ? "Move to Trash" : `Move ${count} items to Trash`}
        shortcut="Del"
        danger
        onClick={run(onMoveToTrash)}
      />
    </div>
  );
}

export function FileManagerBackgroundContextMenu({
  isTrashView,
  pasteDisabled,
  canSelectAll,
  trashIsEmpty,
  x,
  y,
  onClose,
  onEmptyTrash,
  onNewFolder,
  onNewFile,
  onPaste,
  onSelectAll,
}: {
  isTrashView: boolean;
  pasteDisabled: boolean;
  canSelectAll: boolean;
  trashIsEmpty: boolean;
  x: number;
  y: number;
  onClose: () => void;
  onEmptyTrash: () => void;
  onNewFolder: () => void;
  onNewFile: () => void;
  onPaste: () => void;
  onSelectAll: () => void;
}) {
  const run = (action: () => void) => () => {
    action();
    onClose();
  };

  if (isTrashView) {
    return (
      <div role="menu" aria-label="Trash" data-state="open" ref={fitInParent} className={MENU} style={{ left: x, top: y }} onClick={(e) => e.stopPropagation()}>
        <MenuItem icon={<CheckCircle2 />} label="Select all" shortcut={mod("A")} disabled={!canSelectAll} onClick={run(onSelectAll)} />
        <Divider />
        <MenuItem icon={<Trash2 />} label="Empty Trash" danger disabled={trashIsEmpty} onClick={run(onEmptyTrash)} />
      </div>
    );
  }

  return (
    <div role="menu" aria-label="Folder actions" data-state="open" ref={fitInParent} className={MENU} style={{ left: x, top: y }} onClick={(e) => e.stopPropagation()}>
      <MenuItem icon={<FolderOpen />} label="New folder" onClick={run(onNewFolder)} />
      <MenuItem icon={<FileText />} label="New file" onClick={run(onNewFile)} />
      <Divider />
      <MenuItem icon={<ClipboardPaste />} label="Paste" shortcut={mod("V")} disabled={pasteDisabled} onClick={run(onPaste)} />
      <MenuItem icon={<CheckCircle2 />} label="Select all" shortcut={mod("A")} disabled={!canSelectAll} onClick={run(onSelectAll)} />
    </div>
  );
}

function Divider() {
  return <div role="separator" className="mx-2 my-1.5 h-px bg-hairline" />;
}

function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="truncate px-3.5 pt-1.5 pb-1 text-xs font-extrabold text-fg-3">{children}</div>;
}

function MenuItem({
  danger,
  disabled,
  icon,
  label,
  shortcut,
  onClick,
}: {
  danger?: boolean;
  disabled?: boolean;
  icon: ReactNode;
  label: string;
  shortcut?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        "flex h-10 w-full items-center gap-3 rounded-[14px] px-3.5 text-left text-sm font-bold transition-colors [&_svg]:size-4 [&_svg]:shrink-0",
        disabled
          ? "cursor-not-allowed text-fg-3 opacity-60"
          : danger
            ? "text-danger-ink hover:bg-danger-soft"
            : "text-fg hover:bg-hover [&_svg]:text-fg-2",
      )}
    >
      {icon}
      <span className="flex-1 truncate">{label}</span>
      {shortcut ? <span className="text-xs font-bold text-fg-3">{shortcut}</span> : null}
    </button>
  );
}

/** Right-click on a folder under Favorites in the sidebar ("Remove or reorder" board). */
export function FavoriteRowMenu({
  name,
  x,
  y,
  onOpen,
  onRemove,
}: {
  name: string;
  x: number;
  y: number;
  onOpen: () => void;
  onRemove: () => void;
}) {
  return (
    <div role="menu" aria-label={`Actions for ${name}`} data-state="open" ref={fitInParent} className={cn(MENU, "w-[270px]")} style={{ left: x, top: y }}>
      <MenuItem icon={<FolderOpen />} label="Open" onClick={onOpen} />
      <MenuItem icon={<MinusCircle />} label="Remove from Favorites" onClick={onRemove} />
      <Divider />
      <p className="px-3.5 pt-1 pb-1.5 text-[13px] font-semibold text-fg-2">The folder stays in Data. Drag a row to change the order.</p>
    </div>
  );
}
