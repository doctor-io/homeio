import "server-only";

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { fileShareLinks } from "@/lib/server/db/schema";
import { serverEnv } from "@/lib/server/env";
import { hashPassword, verifyPassword } from "@/lib/server/modules/auth/password";
import { isHeic } from "@/lib/shared/media-types";
import { getMimeTypeForExtension, resolveReadableFileAbsolutePath } from "@/lib/server/modules/files/service";
import type { FileShareLink, SaveFileShareLinkRequest } from "@/lib/shared/contracts/files";

// Public links to one file ("Share a link" in Files). The token is the only
// secret, so it is long (128 bits) rather than the short code on the canvas.
// Hidden files can't be shared: the path is resolved the way the viewer does,
// without hidden segments, both when the link is made and every time it opens.

type ShareLinkRow = typeof fileShareLinks.$inferSelect;

const DAY_MS = 24 * 60 * 60 * 1000;

function toPublic(row: ShareLinkRow): FileShareLink {
  return {
    token: row.token,
    path: row.path,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    hasPassword: row.passwordHash !== null,
    allowDownload: row.allowDownload,
    createdAt: row.createdAt.toISOString(),
  };
}

export function isShareLinkExpired(row: Pick<ShareLinkRow, "expiresAt">, now = Date.now()) {
  return row.expiresAt !== null && row.expiresAt.getTime() <= now;
}

export async function findShareLinkForPath(path: string): Promise<FileShareLink | null> {
  const [row] = await db.select().from(fileShareLinks).where(eq(fileShareLinks.path, path)).limit(1);
  return row ? toPublic(row) : null;
}

/** Makes the file's link, or changes it; the token stays the same so a link already sent keeps working. */
export async function saveShareLink(input: SaveFileShareLinkRequest): Promise<FileShareLink> {
  const file = await resolveReadableFileAbsolutePath({ path: input.path, includeHidden: false });
  const expiresAt =
    input.expiresInDays === undefined
      ? undefined
      : input.expiresInDays === null
        ? null
        : new Date(Date.now() + input.expiresInDays * DAY_MS);
  const passwordHash =
    input.password === undefined ? undefined : input.password === null ? null : await hashPassword(input.password);

  const [row] = await db
    .insert(fileShareLinks)
    .values({
      token: randomBytes(16).toString("base64url"),
      path: file.path,
      // A new link with no end given lasts a week, like the dialog's default.
      expiresAt: expiresAt === undefined ? new Date(Date.now() + 7 * DAY_MS) : expiresAt,
      passwordHash: passwordHash ?? null,
      allowDownload: input.allowDownload,
    })
    .onConflictDoUpdate({
      target: fileShareLinks.path,
      set: {
        ...(expiresAt === undefined ? {} : { expiresAt }),
        allowDownload: input.allowDownload,
        ...(passwordHash === undefined ? {} : { passwordHash }),
      },
    })
    .returning();
  return toPublic(row);
}

export async function deleteShareLinkForPath(path: string) {
  await db.delete(fileShareLinks).where(eq(fileShareLinks.path, path));
}

/** The live link behind a token: null when it doesn't exist or has expired. */
export async function findOpenShareLink(token: string) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const [row] = await db.select().from(fileShareLinks).where(eq(fileShareLinks.token, token)).limit(1);
  if (!row || isShareLinkExpired(row)) return null;
  return row;
}

export async function checkShareLinkPassword(row: ShareLinkRow, password: string) {
  return row.passwordHash !== null && (await verifyPassword(password, row.passwordHash));
}

/** The cookie a visitor gets for the right password; changing the password voids it. */
export function shareUnlockCookieName(token: string) {
  return `homeio_share_${token}`;
}

export function shareUnlockValue(row: Pick<ShareLinkRow, "token" | "passwordHash">) {
  return createHmac("sha256", `share-link:${serverEnv.AUTH_SESSION_SECRET}`)
    .update(`${row.token}:${row.passwordHash ?? ""}`)
    .digest("base64url");
}

export function isShareLinkUnlocked(row: ShareLinkRow, cookieValue: string | undefined) {
  if (row.passwordHash === null) return true;
  if (!cookieValue) return false;
  const expected = Buffer.from(shareUnlockValue(row));
  const given = Buffer.from(cookieValue);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** The shared file on disk, checked again: it may have moved or become a link since. */
export function resolveSharedFile(row: ShareLinkRow) {
  return resolveReadableFileAbsolutePath({ path: row.path, includeHidden: false });
}

/**
 * How a shared file is shown to a visitor. Only pictures, video and sound play
 * on the page: anything else (HTML, SVG, PDF, text) could run script under this
 * server's address, so it is only ever handed over as a download. A HEIC too: most
 * browsers cannot show it.
 */
export function sharedFileKind(name: string) {
  const extension = name.includes(".") ? name.split(".").pop()!.toLowerCase() : null;
  const mime = getMimeTypeForExtension(extension);
  const inline =
    mime && mime !== "image/svg+xml" && !isHeic(name)
      ? mime.startsWith("image/")
        ? ("image" as const)
        : mime.startsWith("video/")
          ? ("video" as const)
          : mime.startsWith("audio/")
            ? ("audio" as const)
            : null
      : null;
  return { mime: inline ? mime! : "application/octet-stream", inline };
}
