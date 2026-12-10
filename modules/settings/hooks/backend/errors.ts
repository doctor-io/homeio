import { isElevationCancelled } from "@/modules/auth/elevation/elevation-error";

/** The message of the first of these that is an Error: a section shows one banner, the most relevant first. */
export function firstErrorMessage(...errors: unknown[]): string | null {
  const error = errors.find((candidate) => candidate instanceof Error);
  return error instanceof Error ? error.message : null;
}

/**
 * The banner text for a failed action, or nothing when the user cancelled.
 *
 * These two actions ask for the password again, and closing that prompt leaves
 * a rejected mutation behind. Rendering its message puts "Cancelled" in a red
 * banner, which reads as a failure of the restore rather than as the user
 * declining to start one.
 */
export function messageUnlessCancelled(error: unknown): string | null {
  if (isElevationCancelled(error)) return null;
  return error instanceof Error ? error.message : null;
}
