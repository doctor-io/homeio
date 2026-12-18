import type { DragEvent } from "react";

/** A folder of Data dragged toward Favorites, from the files or from the sidebar itself. */
export const FOLDER_DRAG_TYPE = "application/x-homeio-folder";

// The path is only readable on drop; while hovering, the sidebar needs it for the row it draws.
let draggedPath: string | null = null;

/** Folders of Data can go under Favorites; ones in the Trash or on Google Drive cannot. */
export function canBeFavorite(entry: { type: string; path: string }) {
  const top = entry.path.split("/")[0];
  return entry.type === "folder" && top !== "Trash" && top !== "Drive";
}

/** The list with `items` added, or moved if already there, just before `before` (last when null or not in the list). */
export function placedPaths(paths: string[], items: string[], before: string | null) {
  const rest = paths.filter((pathValue) => !items.includes(pathValue));
  const found = before === null ? -1 : rest.indexOf(before);
  const at = found < 0 ? rest.length : found;
  return [...rest.slice(0, at), ...items, ...rest.slice(at)];
}

export function startFolderDrag(event: DragEvent, pathValue: string) {
  draggedPath = pathValue;
  event.dataTransfer.setData(FOLDER_DRAG_TYPE, pathValue);
  event.dataTransfer.effectAllowed = "copyMove";
}

export function endFolderDrag() {
  draggedPath = null;
}

/** The folder being dragged, while a folder drag is over this window. */
export function folderBeingDragged(event: DragEvent) {
  return event.dataTransfer.types.includes(FOLDER_DRAG_TYPE) ? draggedPath : null;
}
