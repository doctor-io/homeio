import "server-only";

import { chown, realpath, rename, rm, stat, writeFile } from "node:fs/promises";

/**
 * Replaces a file only once its new text is safely on disk. Written in place,
 * a full disk or a power cut leaves it empty: an app without its compose file,
 * a server without its fstab. Keeps the owner and mode of the file replaced.
 */
export async function writeFileAtomic(file: string, text: string, options: { mode?: number } = {}) {
  const target = await realpath(file).catch(() => file);
  const current = await stat(target).catch(() => null);
  const next = `${target}.homeio`;
  try {
    await rm(next, { force: true });
    await writeFile(next, text, { encoding: "utf8", flush: true, mode: current ? current.mode & 0o777 : (options.mode ?? 0o666) });
    if (current) await chown(next, current.uid, current.gid);
    await rename(next, target);
  } catch (error) {
    await rm(next, { force: true }).catch(() => undefined);
    throw error;
  }
}
