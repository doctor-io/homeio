import "server-only";

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { getShareInfo, mountShare } from "@/lib/server/modules/files/network-storage";
import { resolvePathWithinFilesRoot } from "@/lib/server/modules/files/path-resolver";
import { createNotification } from "@/lib/server/modules/notifications/service";
import { openSecret, readSetting, sealSecret, writeSetting } from "@/lib/server/modules/system/settings-store";
import type { OffsiteBackup } from "@/lib/shared/contracts/system";

/**
 * "Copy backups elsewhere": after each backup, the archive is copied to a
 * folder on a network share, encrypted with the owner's password if asked, and
 * only the newest `keep` copies stay there. A failed copy never fails the
 * backup: it sends an alert instead.
 *
 * Encrypted file: "HOMEIO1" · salt (16) · iv (12) · AES-256-GCM data · tag (16).
 * The key is scrypt(password, salt). scripts/decrypt-backup.mjs reads it back.
 */

export class OffsiteError extends Error {}

type Stored = Omit<OffsiteBackup, "hasPassword">;
const MAGIC = Buffer.from("HOMEIO1");
const DEFAULT: Stored = { enabled: false, shareId: null, folder: "homeio-backups", encrypt: true, keep: 7, lastCopyAt: null, lastError: null };
const FOLDER = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;

function parse(raw: unknown): Stored {
  const v = { ...DEFAULT, ...((raw ?? {}) as Partial<Stored>) };
  return {
    enabled: v.enabled === true,
    shareId: typeof v.shareId === "string" ? v.shareId : null,
    folder: typeof v.folder === "string" && FOLDER.test(v.folder) ? v.folder : DEFAULT.folder,
    encrypt: v.encrypt !== false,
    keep: Number.isInteger(v.keep) && v.keep >= 1 && v.keep <= 60 ? v.keep : 7,
    lastCopyAt: typeof v.lastCopyAt === "string" ? v.lastCopyAt : null,
    lastError: typeof v.lastError === "string" ? v.lastError : null,
  };
}

export async function readOffsite(): Promise<OffsiteBackup> {
  return { ...parse(await readSetting("offsiteJson")), hasPassword: Boolean(await readSetting("offsitePasswordSecret")) };
}

/** `password`: undefined keeps the saved one. */
export async function writeOffsite(input: Partial<Stored> & { password?: string }): Promise<OffsiteBackup> {
  const current = parse(await readSetting("offsiteJson"));
  const folder = typeof input.folder === "string" ? input.folder.trim() : current.folder;
  if (!FOLDER.test(folder)) throw new OffsiteError("Name the folder with letters, digits, spaces, dots or dashes");
  const next = parse({ ...current, ...input, folder, lastCopyAt: current.lastCopyAt, lastError: current.lastError });
  if (next.enabled && !next.shareId) throw new OffsiteError("Pick where to copy to");
  const hasPassword = input.password !== undefined ? Boolean(input.password) : Boolean(await readSetting("offsitePasswordSecret"));
  if (next.enabled && next.encrypt && !hasPassword) throw new OffsiteError("Choose a password for the copy");
  if (input.password !== undefined) await writeSetting("offsitePasswordSecret", sealSecret(input.password || null));
  await writeSetting("offsiteJson", next);
  return readOffsite();
}

export async function encryptFile(source: string, target: string, password: string) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", scryptSync(password, salt, 32), iv);
  const out = createWriteStream(target);
  out.write(Buffer.concat([MAGIC, salt, iv]));
  await pipeline(createReadStream(source), cipher, out, { end: false });
  await new Promise<void>((resolve, reject) => out.end(cipher.getAuthTag(), (error?: Error | null) => (error ? reject(error) : resolve())));
}

/** For tests and for the restore script's logic: whole-file decrypt. */
export async function decryptFile(source: string, target: string, password: string) {
  const { size } = await stat(source);
  const head = Buffer.alloc(35);
  const tag = Buffer.alloc(16);
  const { open } = await import("node:fs/promises");
  const handle = await open(source, "r");
  try {
    await handle.read(head, 0, 35, 0);
    await handle.read(tag, 0, 16, size - 16);
  } finally {
    await handle.close();
  }
  if (!head.subarray(0, 7).equals(MAGIC)) throw new OffsiteError("Not a Homeio encrypted backup");
  const decipher = createDecipheriv("aes-256-gcm", scryptSync(password, head.subarray(7, 23), 32), head.subarray(23, 35));
  decipher.setAuthTag(tag);
  await pipeline(createReadStream(source, { start: 35, end: size - 17 }), decipher, createWriteStream(target));
}

async function targetFolder(config: Stored) {
  const share = (await getShareInfo()).find((s) => s.id === config.shareId);
  if (!share) throw new OffsiteError("The network share is gone. Pick another one.");
  if (!share.isMounted) await mountShare(share.id);
  const resolved = await resolvePathWithinFilesRoot({ inputPath: `${share.mountPath}/${config.folder}`, requiredPrefix: "Network", allowMissingLeaf: true });
  await mkdir(resolved.absolutePath, { recursive: true });
  return { dir: resolved.absolutePath, label: `${share.share} on ${share.host}` };
}

/** Copies one backup archive; throws on failure (the caller decides how loud). */
export async function copyBackupOffsite(archivePath: string, force = false) {
  const config = parse(await readSetting("offsiteJson"));
  if (!config.enabled && !force) return null;
  const { dir, label } = await targetFolder(config);
  const name = path.basename(archivePath);
  try {
    if (config.encrypt) {
      const password = openSecret(await readSetting("offsitePasswordSecret"));
      if (!password) throw new OffsiteError("The copy's password can no longer be read. Set it again.");
      const partial = path.join(dir, `.${name}.enc.part`);
      await encryptFile(archivePath, partial, password);
      const { rename } = await import("node:fs/promises");
      await rename(partial, path.join(dir, `${name}.enc`));
    } else {
      await copyFile(archivePath, path.join(dir, name));
    }
    // Only Homeio's own copies are ever removed, newest kept.
    const copies = (await readdir(dir)).filter((f) => /^backup-.*\.tar\.gz(\.enc)?$/.test(f)).sort().reverse();
    for (const old of copies.slice(config.keep)) await rm(path.join(dir, old), { force: true });
    await writeSetting("offsiteJson", { ...config, lastCopyAt: new Date().toISOString(), lastError: null });
    return label;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await writeSetting("offsiteJson", { ...config, lastError: message });
    throw error;
  }
}

/** After each backup: never throws, alerts instead. */
export async function copyAfterBackup(archivePath: string) {
  try {
    await copyBackupOffsite(archivePath);
  } catch (error) {
    await createNotification({
      title: "The off-site copy failed",
      body: `The backup itself is fine. ${error instanceof Error ? error.message : ""}`.trim(),
      kind: "error",
      category: "maintenance",
    }).catch(() => undefined);
  }
}
