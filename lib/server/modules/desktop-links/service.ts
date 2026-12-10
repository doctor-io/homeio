import "server-only";

import { randomUUID } from "node:crypto";
import { asc, count, eq } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { desktopLinks } from "@/lib/server/db/schema";
import { desktopLinkInputSchema, type DesktopLink, type DesktopLinkInput } from "@/lib/shared/contracts/desktop-links";

/** ponytail: a fixed cap keeps a runaway client from filling the table; raise it if someone needs more tiles. */
export const MAX_DESKTOP_LINKS = 200;

export class DesktopLinkError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409,
  ) {
    super(message);
  }
}

function toLink(row: typeof desktopLinks.$inferSelect): DesktopLink {
  return { id: row.id, name: row.name, url: row.url, iconUrl: row.iconUrl };
}

function parse(input: DesktopLinkInput) {
  const parsed = desktopLinkInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new DesktopLinkError(parsed.error.issues[0]?.message ?? "Invalid link", 400);
  }
  return { name: parsed.data.name, url: parsed.data.url, iconUrl: parsed.data.iconUrl ?? null };
}

export async function listDesktopLinks(): Promise<DesktopLink[]> {
  const rows = await db.select().from(desktopLinks).orderBy(asc(desktopLinks.createdAt));
  return rows.map(toLink);
}

export async function createDesktopLink(input: DesktopLinkInput): Promise<DesktopLink> {
  const values = parse(input);
  const [{ total }] = await db.select({ total: count() }).from(desktopLinks);
  if (total >= MAX_DESKTOP_LINKS) {
    throw new DesktopLinkError(`A desktop holds up to ${MAX_DESKTOP_LINKS} links.`, 409);
  }
  const [row] = await db.insert(desktopLinks).values({ id: randomUUID(), ...values }).returning();
  return toLink(row);
}

export async function updateDesktopLink(id: string, input: DesktopLinkInput): Promise<DesktopLink> {
  const [row] = await db.update(desktopLinks).set(parse(input)).where(eq(desktopLinks.id, id)).returning();
  if (!row) throw new DesktopLinkError("This link no longer exists.", 404);
  return toLink(row);
}

export async function removeDesktopLink(id: string) {
  const [row] = await db.delete(desktopLinks).where(eq(desktopLinks.id, id)).returning({ id: desktopLinks.id });
  if (!row) throw new DesktopLinkError("This link no longer exists.", 404);
}
