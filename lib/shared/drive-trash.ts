/** In a Trash path, the segment naming the drive an item is on: "Trash/drive:Removable:Samsung/film.mkv". */
export const DRIVE_TRASH_PREFIX = "drive:";

export function isDriveTrashSegments(segments: readonly string[]) {
  return segments[0] === "Trash" && Boolean(segments[1]?.startsWith(DRIVE_TRASH_PREFIX));
}
