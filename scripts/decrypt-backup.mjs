#!/usr/bin/env node
// Turns an off-site copy (backup-….tar.gz.enc) back into the archive Homeio restores.
// Usage: node scripts/decrypt-backup.mjs <file.enc> <out.tar.gz>   (asks for the password)
// Format: "HOMEIO1" · salt (16) · iv (12) · AES-256-GCM data · tag (16); key = scrypt(password, salt, 32).
import { createDecipheriv, scryptSync } from "node:crypto";
import { createReadStream, createWriteStream, openSync, readSync, closeSync, statSync, rmSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { pipeline } from "node:stream/promises";

const [source, target] = process.argv.slice(2);
if (!source || !target) {
  console.error("Usage: node scripts/decrypt-backup.mjs <file.enc> <out.tar.gz>");
  process.exit(2);
}
const rl = createInterface({ input: process.stdin, output: process.stderr });
const password = await rl.question("Password for the copy: ");
rl.close();

const { size } = statSync(source);
const fd = openSync(source, "r");
const head = Buffer.alloc(35);
const tag = Buffer.alloc(16);
readSync(fd, head, 0, 35, 0);
readSync(fd, tag, 0, 16, size - 16);
closeSync(fd);
if (head.subarray(0, 7).toString() !== "HOMEIO1") {
  console.error("Not a Homeio encrypted backup.");
  process.exit(1);
}
const decipher = createDecipheriv("aes-256-gcm", scryptSync(password, head.subarray(7, 23), 32), head.subarray(23, 35));
decipher.setAuthTag(tag);
try {
  await pipeline(createReadStream(source, { start: 35, end: size - 17 }), decipher, createWriteStream(target));
  console.error(`Done: ${target}`);
} catch {
  rmSync(target, { force: true });
  console.error("Wrong password, or the file is damaged.");
  process.exit(1);
}
