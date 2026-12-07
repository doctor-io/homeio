/**
 * Turns Docker's or an app's "address already in use" into a sentence that names
 * the port, or null when the text holds no port conflict.
 */
export function portConflictMessage(text: string) {
  const line = text
    .split("\n")
    .find((entry) => /address already in use|port is already allocated|EADDRINUSE/i.test(entry));
  if (!line) return null;
  // Only a port written after an address counts, so a log timestamp's ":34" does not.
  const ports = [...line.matchAll(/(?:\d{1,3}(?:\.\d{1,3}){3}|\]|::|localhost|\*):(\d{1,5})(?!\d)/gi)];
  const port = ports.at(-1)?.[1];
  const what = port ? `Port ${port} is` : "A port the app needs is";
  return `${what} already in use on this server, so the app could not start. Stop what is using it, or change the app's port in its settings.`;
}
