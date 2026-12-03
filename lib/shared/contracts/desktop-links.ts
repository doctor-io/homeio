import { z } from "zod";

/** A desktop tile that only opens an address (issue #76). */
export type DesktopLink = {
  id: string;
  name: string;
  url: string;
  /** Null: the icon is looked up by its name, then a link glyph. */
  iconUrl: string | null;
};

/** Only http(s): the address ends up in an href, so javascript: and friends never get stored. */
export function isHttpUrl(value: string) {
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

export const desktopLinkInputSchema = z.object({
  name: z.string().trim().min(1, "Give it a name").max(80),
  url: z.string().trim().max(2000).refine(isHttpUrl, "Use an address starting with http:// or https://"),
  iconUrl: z
    .string()
    .trim()
    .max(1000)
    .refine((value) => value.length === 0 || isHttpUrl(value), "Use an address starting with http:// or https://")
    .transform((value) => value || null)
    .nullable()
    .optional(),
});

export type DesktopLinkInput = z.input<typeof desktopLinkInputSchema>;

/** Where the link's tile sits in the desktop's saved order, next to app ids. */
export const desktopLinkOrderId = (id: string) => `link:${id}`;
