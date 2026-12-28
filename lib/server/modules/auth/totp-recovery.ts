import "server-only";
import { readFile, stat } from "node:fs/promises";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/server/db/drizzle";
import { sessions, users } from "@/lib/server/db/schema";
import { pgPool } from "@/lib/server/db/postgres";
import { readAuthenticatorRecovery, SettingsExportError } from "@/lib/server/modules/system/settings-export";
import { encryptSecret } from "./totp-crypto";
import { generateBackupCodes, verifyTotp } from "./totp";

export async function recoverAuthenticator(input: { file: Buffer; password: string; username: string; code: string }) {
  const secret = readAuthenticatorRecovery(input.file, input.password, input.username);
  if (!/^\d{6}$/.test(input.code) || !verifyTotp(secret, input.code)) {
    throw new SettingsExportError("Authenticator code did not match. Check that the server clock is synchronized and use a current code from the original authenticator.");
  }
  const [user] = await db.select({ id: users.id, passwordHash: users.passwordHash }).from(users).where(eq(users.username, input.username)).limit(1);
  if (!user) throw new SettingsExportError("The username does not exist on this server.");
  const codes = await generateBackupCodes();
  const encryptedSecret = encryptSecret(secret);
  const encryptedCodes = encryptSecret(JSON.stringify(codes.hashes));
  await db.transaction(async tx => {
    // The operating-system administrator has selected the account explicitly.
    // Never change its password, ID, or other settings.
    const updated = await tx.update(users).set({
      totpSecret: encryptedSecret, totpBackupCodes: encryptedCodes, totpEnabled: true, totpEnrolledAt: new Date(),
    }).where(and(eq(users.id, user.id), eq(users.passwordHash, user.passwordHash))).returning({ id: users.id });
    if (updated.length !== 1) throw new SettingsExportError("Account changed during recovery. Try again.");
    await tx.delete(sessions).where(eq(sessions.userId, user.id));
  });
  return codes.plaintext;
}

async function main() {
  if (process.getuid?.() !== 0) throw new SettingsExportError("Run authenticator recovery as the local system administrator.");
  if (!process.env.DATABASE_URL || !process.env.AUTH_SESSION_SECRET) throw new SettingsExportError("Homeio database and session configuration must be loaded from the installation environment.");
  const [filename, username] = process.argv.slice(2);
  if (!filename || !username) throw new SettingsExportError("Specify the settings export and target username.");
  const info = await stat(filename);
  if (!info.isFile() || info.size > 20 * 1024 * 1024) throw new SettingsExportError("Choose a settings file smaller than 20 MiB.");
  // The shell wrapper sends both secrets via stdin, not the environment or argv.
  let input = "";
  for await (const chunk of process.stdin) {
    input += String(chunk);
    if (input.length > 4096) throw new SettingsExportError("Invalid recovery input.");
  }
  const [password, code] = input.split("\n");
  if (!password || !code) throw new SettingsExportError("A settings-file password and current authenticator code are required.");
  const codes = await recoverAuthenticator({ file: await readFile(filename), username, password, code });
  console.log("Authenticator restored. All Homeio sessions for this account have been signed out.");
  console.log("Save these replacement one-time backup codes privately; old backup codes are invalid:");
  for (const recoveryCode of codes) console.log(recoveryCode);
}
if (require.main === module) {
  main().catch(error => {
    console.error(error instanceof SettingsExportError ? error.message : "Authenticator recovery failed. No secret was printed.");
    process.exitCode = 1;
  }).finally(() => pgPool.end());
}
