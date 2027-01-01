import "server-only";

import { execFile } from "node:child_process";
import { constants, setPriority } from "node:os";
import { promisify } from "node:util";
import { logServerAction } from "@/lib/server/logging/logger";

const execFileAsync = promisify(execFile);

/**
 * The one place in the server that starts a process.
 *
 * Before this existed, nineteen files reached for `execFile` on their own and
 * between them launched twenty different binaries. Nothing listed what the app
 * could run, so nothing could be reviewed: a feature that wanted to shell out
 * just did, and `disks/wipe` sat at the same distance from the operating system
 * as the weather widget.
 *
 * Feature modules call the small wrappers beside this file — `systemd.ts`,
 * `docker.ts` — and those call `run`. `platform-boundary.test.ts` keeps it that
 * way: `node:child_process` is importable here and nowhere else under
 * `lib/server`.
 */

/** Everything the server is allowed to execute, and why. */
export const ALLOWED_BINARIES = {
  systemctl: "service lifecycle",
  "systemd-run": "detached units that outlive the request that scheduled them",
  docker: "container and compose operations",
  git: "app store catalog checkouts",
  tar: "backup archives",
  unzip: "app store archive extraction",
  mount: "removable and network storage",
  mountpoint: "asking whether a path is already a mount",
  net: "Samba usershare management",
  smbpasswd: "giving each Homeio account its Samba password, for shared folders",
  getent: "checking whether a Linux account exists before Samba needs one",
  useradd: "creating the no-login Linux account Samba needs behind a Homeio account",
  groupadd: "the homeio-share group that may write in shared folders",
  usermod: "adding a share login to the homeio-share group",
  getfacl: "checking whether a shared folder already lets share logins write",
  setfacl: "letting share logins write in a shared folder",
  smbclient: "listing what an SMB server offers",
  "avahi-browse": "discovering shares advertised on the local network",
  umount: "removable and network storage",
  lsblk: "disk inventory",
  blkid: "reading a partition's UUID and filesystem before mounting it",
  parted: "partitioning",
  wipefs: "erasing a disk the operator asked to erase",
  // One entry per filesystem rather than a pattern: the point of the list is
  // that a reader can see everything the app can run, and "mkfs.*" hides how
  // many of those there are and what they do.
  "mkfs.ext4": "formatting a partition as ext4",
  "mkfs.ext3": "formatting a partition as ext3",
  "mkfs.btrfs": "formatting a partition as btrfs",
  "mkfs.xfs": "formatting a partition as xfs",
  "mkfs.ntfs": "formatting a partition as ntfs",
  "mkfs.vfat": "formatting a partition as vfat",
  "mkfs.exfat": "formatting a partition as exfat",
  udisksctl: "desktop-session disk operations",
  tailscale: "tailnet status and enrolment",
  ufw: "firewall rules",
  timedatectl: "reading and setting the system timezone",
  hostnamectl: "reading and setting the system hostname",
  hostname: "reading the hostname where hostnamectl is absent",
  which: "locating a binary before depending on it",
  journalctl: "reading the system and unit journals",
  sshd: "checking the SSH configuration Homeio writes before reloading it",
  nginx: "checking and reloading the web server after adding a domain's certificate",
  pg_dump: "database backups",
  openssl: "generating a local pinned HA node leaf certificate",
  virsh: "virtual machines (Machines), through libvirt",
  "qemu-img": "creating, converting and growing virtual machine disks",
  xz: "unpacking the Home Assistant OS disk image",
  ffprobe: "reading a video's date, size and place for Photos",
  ffmpeg: "a video's thumbnail and 720p copy for Photos",
  "heif-convert": "an iPhone's HEIC photo as a JPEG, for Photos and Files",
  bash: "restore and factory-reset scripts, which are shell by nature",
  sh: "vendor install scripts",
} as const;

/**
 * What this list does not cover, said plainly.
 *
 * `bash` and `sh` are on it, and anything they are handed runs outside every
 * guarantee above. The restore script alone reaches psql, tar, find and rm —
 * none of which appear here, because Node never spawns them. The allowlist
 * governs what this process starts, not what those processes go on to start.
 *
 * That is why the shell commands in backup-service are built in code, from
 * values that never came off a request, and escaped with `shellEscape`. The
 * boundary for them is the code that writes the string, not this file. Adding
 * a shell command that interpolates user input would step around everything
 * here without tripping a single test.
 */

export type AllowedBinary = keyof typeof ALLOWED_BINARIES;

/**
 * Binaries that only those scripts reach, and that a feature still has to find
 * before it offers itself. Node never runs one: checking for it runs `which`.
 */
export const SCRIPT_ONLY_BINARIES = {
  psql: "the restore script's database load",
} as const;

export type ScriptOnlyBinary = keyof typeof SCRIPT_ONLY_BINARIES;

export type RunOptions = {
  cwd?: string;
  /** Defaults to 60s. A command with no ceiling is a hung request. */
  timeoutMs?: number;
  /** Bytes of stdout to buffer. Defaults to 1 MB. */
  maxBuffer?: number;
  env?: NodeJS.ProcessEnv;
  /**
   * Exit codes to treat as success, beyond 0. `unzip` answers 1 for "extracted,
   * with warnings", which some callers accept and others do not — so it is the
   * caller that says, rather than the wrapper deciding for everyone.
   */
  allowedExitCodes?: readonly number[];
  /**
   * Arguments safe to write to the log. Anything not listed is replaced, so a
   * connector token pasted into an argument does not end up in the journal.
   */
  loggableArgs?: readonly string[];
  /** Gives way to everything else on the machine: for long work nobody is waiting for. */
  lowPriority?: boolean;
  /** Written to stdin, then closed. Never logged: it is how secrets reach `smbpasswd -s`. */
  input?: string;
  /**
   * Do not log a failure. For availability probes ("is pg_dump here?")
   * where absence is an expected answer in a container, not an event:
   * the caller turns it into a plain availability message instead.
   */
  quiet?: boolean;
};

export type RunResult = {
  stdout: string;
  stderr: string;
  /**
   * How the command ended. Only ever non-zero for a code the caller listed in
   * `allowedExitCodes`, and there it is the answer rather than a failure:
   * `mountpoint` says "no" with an exit code and nothing on stdout, so a caller
   * that cannot read it has to choose between a wrong answer and an error log
   * for a normal reply.
   */
  exitCode: number;
};

export class ProcessError extends Error {
  readonly binary: AllowedBinary;
  readonly exitCode: number | null;
  /**
   * The system error code — `ENOENT` when the binary is not installed,
   * `EACCES` when it cannot be run. Several features degrade rather than fail
   * when a tool is absent, and this is how they tell the difference between
   * "not here" and "here and unhappy". Dropping it, as an earlier version of
   * this class did, turns a missing command into a generic failure.
   */
  readonly code: string | null;
  readonly stderr: string;
  readonly timedOut: boolean;

  constructor(
    binary: AllowedBinary,
    cause: NodeJS.ErrnoException & { code?: number | string; stderr?: string; killed?: boolean; signal?: string },
  ) {
    const timedOut = cause.killed === true || cause.signal === "SIGTERM" || cause.code === "ETIMEDOUT";
    const stderr = typeof cause.stderr === "string" ? cause.stderr.trim() : "";

    // ENOENT from a spawn means the binary is not on this host. Node's own
    // wording for that is "spawn wipefs ENOENT", which reads like an internal
    // fault rather than a missing package — and the same string appears when
    // the *working directory* is gone, which is how a missing app directory
    // once sent someone hunting for a broken Docker install.
    const notInstalled = cause.code === "ENOENT";

    super(
      timedOut
        ? `${binary} timed out`
        : notInstalled
          ? `${binary} is not available on this host`
          : stderr || cause.message || `${binary} failed`,
    );

    this.name = "ProcessError";
    this.binary = binary;
    this.exitCode = typeof cause.code === "number" ? cause.code : null;
    this.code = typeof cause.code === "string" ? cause.code : null;
    this.stderr = stderr;
    this.timedOut = timedOut;
  }
}

/**
 * Binaries already reported absent, so the journal says so once rather than on
 * every poll. Cleared only by a restart, which is also when the answer could
 * have changed.
 */
const reportedMissing = new Set<AllowedBinary>();

function redact(args: readonly string[], loggable?: readonly string[]) {
  if (!loggable) return args.map(() => "…");
  return args.map((arg) => (loggable.includes(arg) ? arg : "…"));
}

/**
 * Runs an allowed binary and returns its output.
 *
 * Throws {@link ProcessError} on a non-zero exit or a timeout — with the
 * child's stderr as the message, because the shape of the failure is what the
 * caller needs to report and the alternative is "command failed".
 */
export async function run(
  binary: AllowedBinary,
  args: readonly string[],
  options: RunOptions = {},
): Promise<RunResult> {
  if (!(binary in ALLOWED_BINARIES)) {
    // Unreachable through the type system; reachable through a cast, which is
    // exactly the case worth refusing loudly.
    throw new Error(`Refusing to run "${binary}": not in the platform allowlist`);
  }

  const timeoutMs = options.timeoutMs ?? 60_000;

  try {
    // `execFile` normally resolves with both streams. A command that writes
    // nothing — or a stub standing in for one — can leave the result, or
    // either stream, undefined. The caller should get empty strings rather
    // than a crash inside the wrapper that exists to make this safer.
    const pending = execFileAsync(binary, [...args], {
      cwd: options.cwd,
      timeout: timeoutMs,
      maxBuffer: options.maxBuffer ?? 1024 * 1024,
      env: options.env,
    });
    if (options.lowPriority && pending.child?.pid) {
      try {
        setPriority(pending.child.pid, constants.priority.PRIORITY_LOW);
      } catch {
        // Already finished, or not allowed: it runs at the usual priority.
      }
    }
    if (options.input !== undefined) {
      // A command may end without reading its input (EPIPE). Its exit code is the answer.
      pending.child?.stdin?.on("error", () => {});
      pending.child?.stdin?.end(options.input);
    }
    const result = await pending;

    // `promisify(execFile)` normally resolves with `{ stdout, stderr }`,
    // through a custom symbol on the real function. Replace child_process and
    // that symbol goes with it, leaving plain promisify semantics: the first
    // value after the error, which is stdout on its own. The previous
    // hand-rolled wrappers each carried this branch; it belongs here now.
    if (typeof result === "string" || Buffer.isBuffer(result)) {
      return { stdout: result.toString(), stderr: "", exitCode: 0 };
    }

    return {
      stdout: result?.stdout?.toString() ?? "",
      stderr: result?.stderr?.toString() ?? "",
      exitCode: 0,
    };
  } catch (cause) {
    const error = new ProcessError(binary, cause as NodeJS.ErrnoException);

    if (
      error.exitCode !== null &&
      options.allowedExitCodes?.includes(error.exitCode) &&
      !error.timedOut
    ) {
      const partial = cause as { stdout?: string; stderr?: string };
      return {
        stdout: partial?.stdout?.toString() ?? "",
        stderr: partial?.stderr?.toString() ?? "",
        exitCode: error.exitCode,
      };
    }

    // A binary that is not installed is a fact about the host, not an event:
    // it will be just as missing on the next poll. The disk list asks lsblk
    // every five seconds and degrades to "no disks" when it is absent, which
    // in the Docker image meant an ERROR line every five seconds forever. Say
    // it once, at a level that matches what it is, and stay quiet after.
    const missing = error.code === "ENOENT";
    const alreadySaid = missing && reportedMissing.has(binary);
    if (missing) reportedMissing.add(binary);

    if (!alreadySaid && !options.quiet) {
      logServerAction({
        level: missing ? "warn" : "error",
        layer: "system",
        action: "platform.run",
        // The rendered line takes its word from `status`, not `level`, so a
        // missing binary logged with status "error" still reads ERROR however
        // the level is set — which is how a test can assert a warning while
        // the operator sees an error.
        status: missing ? "info" : "error",
        meta: {
          binary,
          args: redact(args, options.loggableArgs),
          timedOut: error.timedOut,
          exitCode: error.exitCode,
        },
        error,
      });
    }

    throw error;
  }
}

/**
 * Whether a failure means "that command is not on this machine".
 *
 * Five modules were answering this by searching the error message for "enoent"
 * or "not found", and every one of them broke the moment the message was made
 * readable. The code is a field on {@link ProcessError} for exactly this: a
 * caller deciding whether to degrade gracefully should not depend on how the
 * sentence happens to be worded.
 *
 * The string fallbacks stay for errors that did not come through this layer —
 * a stray `ENOENT` from `fs`, or a tool that reports a missing dependency of
 * its own on stderr.
 */
export function isCommandMissing(error: unknown): boolean {
  if (error instanceof ProcessError) return error.code === "ENOENT";
  if (!(error instanceof Error)) return false;

  const haystack = `${error.message} ${(error as { stderr?: string }).stderr ?? ""}`.toLowerCase();
  return (
    haystack.includes("enoent") ||
    haystack.includes("no such file") ||
    haystack.includes("not found") ||
    haystack.includes("is not available on this host")
  );
}

/**
 * Whether a binary is present, without caring what it prints.
 *
 * Several features degrade rather than fail when a tool is missing, and they
 * were each calling `which` and interpreting the throw. This gives them one
 * answer to read.
 */
const availabilityCache = new Map<string, Promise<boolean>>();

/** Test seam only: a present binary is cached for the life of the process. */
export function _resetBinaryAvailabilityForTesting(): void {
  availabilityCache.clear();
}

export async function isAvailable(binary: AllowedBinary | ScriptOnlyBinary): Promise<boolean> {
  // A present binary stays present, so that answer is cached: backup/restore
  // availability is polled and must not spawn `which` on every poll. An
  // absent one is not cached — installing the tool must make the feature
  // available without a restart — and the probe is quiet, so re-asking
  // neither logs nor errors in Docker, where pg_dump, psql and systemd-run
  // are simply absent.
  let cached = availabilityCache.get(binary);
  if (!cached) {
    cached = run("which", [binary], {
      timeoutMs: 5_000, allowedExitCodes: [1], quiet: true,
    })
      // `which` answers with its exit code: 0 found, 1 not found. Reading
      // stdout instead made a successful probe with no output (a stub, a
      // wrapper) report a present binary as missing.
      .then(({ exitCode }) => exitCode === 0)
      .catch(() => false);
    availabilityCache.set(binary, cached);
    void cached.then((present) => {
      if (!present && availabilityCache.get(binary) === cached) {
        availabilityCache.delete(binary);
      }
    });
  }
  return cached;
}
