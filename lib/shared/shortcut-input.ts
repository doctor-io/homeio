import { z } from "zod";

function isHttpUrl(value: string) {
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

const optionalHttpUrl = z
  .string()
  .trim()
  .max(500)
  .refine((value) => value.length === 0 || isHttpUrl(value), "Must be an http(s) URL")
  .nullable()
  .optional();

/**
 * What a shortcut needs: a name, and either a URL or a port. Shared by the API
 * and the dialog, so the form refuses what the server would refuse.
 */
export const desktopShortcutInputSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(80),
    url: optionalHttpUrl,
    port: z.number().int().min(1).max(65535).nullable().optional(),
    iconUrl: optionalHttpUrl,
  })
  .refine(
    (value) => Boolean(value.url && value.url.length > 0) !== (value.port !== null && value.port !== undefined),
    { message: "Give either a URL or a port", path: ["url"] },
  );

export type ParsedDesktopShortcutInput = z.infer<typeof desktopShortcutInputSchema>;
