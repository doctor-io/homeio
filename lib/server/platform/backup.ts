import "server-only";

import { run } from "@/lib/server/platform/process";

/**
 * The two tools a backup is made of.
 *
 * Both take a secret or a filesystem tree as an argument, and both have already
 * cost this project a bad night. `pg_dump` is handed a connection string
 * complete with password; `tar` is handed the paths that decide what a restore
 * will later delete. Neither belongs in a feature module spelling out argv by
 * hand.
 */

/**
 * Dumps a database to a file.
 *
 * The connection string carries the password, so it is never logged — not the
 * host, not the database name, nothing. There is no argument here worth a log
 * line, and one of them would leak the credential.
 */
export async function dumpDatabase(connectionString: string, outputPath: string) {
  // Keep the optional history schema/preferences, not copies of personal text.
  await run("pg_dump", ["--file", outputPath, "--exclude-table-data=public.file_versions", connectionString], {
    // A dump of a large install is minutes, not seconds.
    timeoutMs: 30 * 60_000,
    env: process.env,
    loggableArgs: ["--file", outputPath],
  });
}

/**
 * Creates a gzipped archive.
 *
 * The argument list is built by the caller because tar's `-C` and `--transform`
 * are positional — their effect depends on what follows them — so an
 * abstraction that reordered them would quietly change what ends up in the
 * archive. What this adds is the timeout, the environment, and a log line that
 * records the destination without the whole tree.
 */
export async function createArchive(args: readonly string[], { archivePath }: { archivePath: string }) {
  await run("tar", ["--warning=no-file-changed", ...args], {
    timeoutMs: 60 * 60_000,
    env: process.env,
    loggableArgs: ["-czf", archivePath],
    // 1 is "some file changed while it was read": a document saved during the
    // night. The archive is still whole; failing the backup for it lost every
    // other file. Apps and machines are staged consistently beforehand.
    allowedExitCodes: [1],
  });
}

/** An uncompressed tar of one folder, for staging an app while it is stopped. */
export async function createPlainArchive(archivePath: string, parent: string, name: string) {
  await run("tar", ["-cf", archivePath, "-C", parent, name], {
    timeoutMs: 60 * 60_000,
    env: process.env,
    loggableArgs: ["-cf", archivePath, name],
  });
}

/** A cold app archive must fail if any file changes or cannot be read. */
export async function createColdAppArchive(archivePath: string, stackDir: string, dataRoot: string, appId: string) {
  await run("tar", ["-czf", archivePath, "--one-file-system", "-C", stackDir, "docker-compose.yml", ".env", "-C", dataRoot, appId], {
    timeoutMs: 60 * 60_000,
    env: process.env,
    loggableArgs: ["-czf", archivePath],
  });
}
