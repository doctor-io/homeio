import "server-only";

/** "v4.2.0" and "version-4.2.0" → [4, 2, 0]: without the prefix gone, the first number was lost. */
function tagSegments(tag: string): number[] {
  return tag.replace(/^v(?:ersion-)?(?=\d)/i, "").split(".").map((s) => parseInt(s, 10) || 0);
}

/** Compare two image tags as dot-separated numeric segments. Returns >0 if a > b. */
export function compareImageTags(a: string, b: string): number {
  const pa = tagSegments(a);
  const pb = tagSegments(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Extract the tag from an image reference (e.g. "nginx:1.25.3" → "1.25.3"). */
export function extractImageTag(image: string | null | undefined): string | null {
  if (!image) return null;
  const lastSlash = image.lastIndexOf("/");
  const lastColon = image.lastIndexOf(":");
  if (lastColon > lastSlash) return image.slice(lastColon + 1) || null;
  return null;
}

/**
 * True for "latest", "stable", "lts-alpine" or no tag at all: there is no version to compare,
 * and an update would overwrite the user's choice.
 */
export function hasUnversionedTag(image: string): boolean {
  return !/\d/.test(extractImageTag(image) ?? "");
}

/**
 * Returns true when the catalog template has a strictly newer tag than
 * what is currently written in the installed compose file.
 */
export function isTagUpdateAvailable(
  installedImage: string | null | undefined,
  catalogImage: string | null | undefined,
): boolean {
  if (!installedImage || hasUnversionedTag(installedImage)) return false;
  const installedTag = extractImageTag(installedImage);
  const catalogTag = extractImageTag(catalogImage);
  if (!installedTag || !catalogTag) return false;
  return compareImageTags(catalogTag, installedTag) > 0;
}

/**
 * True when the first number changes (v4 → v5): it can need a change by hand, so the person
 * installs it, never the nightly update. A year or a date (2026.12 → 2027.1) is not a major version.
 */
export function isMajorTagUpdate(
  installedImage: string | null | undefined,
  catalogImage: string | null | undefined,
): boolean {
  if (!isTagUpdateAvailable(installedImage, catalogImage)) return false;
  const [from] = tagSegments(extractImageTag(installedImage) ?? "");
  const [to] = tagSegments(extractImageTag(catalogImage) ?? "");
  return from !== to && !(from >= 1000 && to >= 1000);
}
