"use client";

import {
  Copy,
  Download,
  FolderInput,
  Pencil,
  RotateCcw,
  Trash2,
  X,
} from "@/components/icons/platform-icons";
import { cn } from "@/lib/utils";
import { formatFileSize, type FileEntry } from "@/modules/files/components/file-manager-presenters";
import type { ReactNode } from "react";

// The floating bar from the canvas ("Select several files"): what is selected,
// and what can be done with all of it at once. Its colours are inverted from
// the window's (dark on light, light on dark) so it reads as a layer above.

type SelectionBarProps = {
  entries: FileEntry[];
  isTrashView: boolean;
  onClear: () => void;
  onCopyTo: () => void;
  onDelete: () => void;
  onDeleteForever: () => void;
  onDownload: () => void;
  onMoveTo: () => void;
  onRename: () => void;
  onRestore: () => void;
};

function BarButton({
  children,
  danger,
  icon,
  onClick,
}: {
  children: ReactNode;
  danger?: boolean;
  icon: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex h-11 shrink-0 items-center gap-2 rounded-full px-3.5 text-sm font-bold transition-colors [&_svg]:size-[17px]",
        danger
          ? "bg-[rgba(229,72,77,0.16)] px-4 font-extrabold text-[#FF6B6B] hover:bg-[rgba(229,72,77,0.26)] dark:text-[#C62A2F]"
          : "hover:bg-white/10 dark:hover:bg-black/8",
      )}
    >
      {icon}
      <span className="hidden @3xl/files:inline">{children}</span>
    </button>
  );
}

/** Total size of the selected files; folders are not walked. */
function selectionSize(entries: FileEntry[]) {
  const bytes = entries.reduce((sum, entry) => sum + (entry.type === "file" ? entry.sizeBytes ?? 0 : 0), 0);
  const folders = entries.filter((entry) => entry.type === "folder").length;
  if (bytes === 0) return folders > 0 ? (folders === 1 ? "1 folder" : `${folders} folders`) : null;
  const size = formatFileSize(bytes);
  return folders > 0 ? `${size} + ${folders === 1 ? "1 folder" : `${folders} folders`}` : size;
}

export function SelectionBar({
  entries,
  isTrashView,
  onClear,
  onCopyTo,
  onDelete,
  onDeleteForever,
  onDownload,
  onMoveTo,
  onRename,
  onRestore,
}: SelectionBarProps) {
  const count = entries.length;
  const size = selectionSize(entries);

  return (
    <div
      role="toolbar"
      aria-label={count === 1 ? "1 item selected" : `${count} items selected`}
      className="animate-homeio-in absolute inset-x-0 bottom-5 z-30 mx-auto flex w-max max-w-[calc(100%-2rem)] items-center gap-1 overflow-x-auto rounded-[26px] bg-inverse py-2 pr-2 pl-[18px] whitespace-nowrap text-inverse-ink shadow-[0_18px_44px_rgba(0,0,0,0.3)]"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <span className="mr-2.5 flex flex-col">
        <span className="text-[15px] font-extrabold">{count} selected</span>
        {size ? <span className="text-xs font-semibold opacity-70">{size}</span> : null}
      </span>

      {isTrashView ? (
        <>
          <BarButton icon={<RotateCcw />} onClick={onRestore}>
            Restore
          </BarButton>
          <BarButton danger icon={<Trash2 />} onClick={onDeleteForever}>
            Delete for good
          </BarButton>
        </>
      ) : (
        <>
          <BarButton icon={<Download />} onClick={onDownload}>
            Download
          </BarButton>
          <BarButton icon={<FolderInput />} onClick={onMoveTo}>
            Move to…
          </BarButton>
          <BarButton icon={<Copy />} onClick={onCopyTo}>
            Copy to…
          </BarButton>
          {count === 1 ? (
            <BarButton icon={<Pencil />} onClick={onRename}>
              Rename
            </BarButton>
          ) : null}
          <BarButton danger icon={<Trash2 />} onClick={onDelete}>
            Delete
          </BarButton>
        </>
      )}

      <button
        type="button"
        aria-label="Clear selection"
        onClick={onClear}
        className="ml-1 flex size-11 shrink-0 items-center justify-center rounded-full bg-white/10 transition-colors hover:bg-white/16 dark:bg-black/6 dark:hover:bg-black/10"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}
