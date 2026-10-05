"use client";

import { useEffect, useEffectEvent, type RefObject } from "react";
import { toFilePath } from "@/modules/files/hooks/useFiles";
import type { FileEntry } from "@/modules/files/components/file-manager-presenters";
import type {
  ClipboardState,
  FileManagerAction,
  ViewMode,
} from "@/modules/files/components/manager/file-manager-state";
import {
  columnsInGrid,
  moveFocus,
  selectAll,
  selectedInOrder,
  type Selection,
} from "@/modules/files/lib/selection";

type UseFileManagerKeyboardArgs = {
  /** Keys are read only while focus is inside this element: the Files window. */
  rootRef: RefObject<HTMLElement | null>;
  clipboardState: ClipboardState | null;
  /** A dialog or menu of the file manager is open and owns the keyboard. */
  overlayOpen: boolean;
  currentPath: string[];
  dispatch: (action: FileManagerAction) => void;
  isStarredView: boolean;
  isTrashView: boolean;
  openFileOpen: boolean;
  searchQuery: string;
  selection: Selection;
  sortedEntries: FileEntry[];
  viewMode: ViewMode;
  onCopyEntries: (entries: FileEntry[], operation: "copy" | "move") => void;
  onDeleteForever: (entries: FileEntry[]) => void;
  onMoveToTrash: (entries: FileEntry[]) => void;
  onNavigateTo: (entry: FileEntry) => void;
  onNavigateUp: () => void;
  onPaste: (destinationPath: string) => Promise<void>;
  onRenameEntry: (entry: FileEntry) => void;
};

/** Columns of the grid as laid out right now, from the items' positions. */
function measureColumns(root: HTMLElement | null) {
  if (!root) return 1;
  const items = root.querySelectorAll<HTMLElement>("[data-entry-path]");
  const tops: number[] = [];
  for (const item of items) {
    tops.push(item.getBoundingClientRect().top);
    if (tops.length > 24) break;
  }
  return columnsInGrid(tops);
}

function scrollIntoView(root: HTMLElement | null, path: string | null) {
  if (!root || !path) return;
  const item = root.querySelector<HTMLElement>(`[data-entry-path="${CSS.escape(path)}"]`);
  item?.scrollIntoView?.({ block: "nearest" });
}

/**
 * The file manager's keyboard, as on a desktop: arrows move (by a row in the
 * grid), Shift extends, Enter or Ctrl/Cmd+↓ opens, Backspace or Ctrl/Cmd+↑
 * goes up, Delete trashes (deletes for good in the Trash, after asking), F2
 * renames, Ctrl/Cmd+A/C/X/V, Esc clears the selection, then the search. An
 * open file's viewer handles its own keys.
 */
export function useFileManagerKeyboard(args: UseFileManagerKeyboardArgs) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const {
      clipboardState,
      currentPath,
      dispatch,
      isStarredView,
      isTrashView,
      onCopyEntries,
      onDeleteForever,
      onMoveToTrash,
      onNavigateTo,
      onNavigateUp,
      onPaste,
      onRenameEntry,
      openFileOpen,
      overlayOpen,
      rootRef,
      searchQuery,
      selection,
      sortedEntries,
      viewMode,
    } = args;

    const target = event.target as HTMLElement | null;
    const tag = target?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;
    if (target?.closest(".monaco-editor")) return;
    if (overlayOpen) return;

    const isMod = event.ctrlKey || event.metaKey;
    const order = sortedEntries.map((entry) => entry.path);
    const byPath = new Map(sortedEntries.map((entry) => [entry.path, entry]));
    const selected = selectedInOrder(selection, order)
      .map((path) => byPath.get(path))
      .filter((entry): entry is FileEntry => Boolean(entry));
    const focused = selection.focus ? byPath.get(selection.focus) ?? null : null;

    // An open file has its own keys (Escape asks before losing edits).
    if (openFileOpen) return;

    if (event.key === "Escape") {
      if (selection.selected.size > 0) dispatch({ type: "CLEAR_SELECTION" });
      else if (searchQuery) dispatch({ type: "SET_SEARCH_QUERY", query: "" });
      else return;
      event.preventDefault();
      return;
    }

    const goUp = event.key === "Backspace" || (isMod && event.key === "ArrowUp");
    if (goUp) {
      if (currentPath.length > 0 && !isStarredView) {
        event.preventDefault();
        onNavigateUp();
      }
      return;
    }

    if (event.key === "Enter" || (isMod && event.key === "ArrowDown")) {
      if (!focused) return;
      event.preventDefault();
      onNavigateTo(focused);
      return;
    }

    if (order.length === 0) return;

    const arrows: Record<string, number> = { ArrowDown: 1, ArrowUp: -1 };
    if (viewMode === "grid") {
      const columns = measureColumns(rootRef.current);
      arrows.ArrowDown = columns;
      arrows.ArrowUp = -columns;
      arrows.ArrowRight = 1;
      arrows.ArrowLeft = -1;
    }
    if (event.key in arrows && !isMod) {
      event.preventDefault();
      const next = moveFocus(selection, order, arrows[event.key], { range: event.shiftKey });
      dispatch({ type: "SET_SELECTION", selection: next });
      scrollIntoView(rootRef.current, next.focus);
      return;
    }
    if (viewMode === "list" && !isMod) {
      // Lists keep the old ←/→: up a folder, into a folder.
      if (event.key === "ArrowLeft" && currentPath.length > 0 && !isStarredView) {
        event.preventDefault();
        onNavigateUp();
        return;
      }
      if (event.key === "ArrowRight" && focused?.type === "folder") {
        event.preventDefault();
        onNavigateTo(focused);
        return;
      }
    }

    if (event.key === "Delete" || (isMod && event.key === "Backspace")) {
      if (selected.length === 0) return;
      event.preventDefault();
      if (isTrashView) onDeleteForever(selected);
      else onMoveToTrash(selected);
      return;
    }

    if (event.key === "F2") {
      if (!focused || isTrashView || selected.length > 1) return;
      event.preventDefault();
      onRenameEntry(focused);
      return;
    }

    if (!isMod) return;
    const key = event.key.toLowerCase();

    if (key === "a") {
      event.preventDefault();
      dispatch({ type: "SET_SELECTION", selection: selectAll(order) });
      return;
    }

    if (key === "c" || key === "x") {
      if (isTrashView || selected.length === 0) return;
      event.preventDefault();
      onCopyEntries(selected, key === "c" ? "copy" : "move");
      return;
    }

    if (key === "v") {
      if (!clipboardState || isTrashView || isStarredView) return;
      event.preventDefault();
      void onPaste(toFilePath(currentPath));
    }
  });

  useEffect(() => {
    const root = args.rootRef.current;
    if (!root) return;
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    root.addEventListener("keydown", listener);
    return () => root.removeEventListener("keydown", listener);
  }, [args.rootRef]);
}
