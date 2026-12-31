import "server-only";

import path from "node:path";
import { existsSync } from "node:fs";
import { open, readFile, stat } from "node:fs/promises";
import { compare, prerelease, valid } from "semver";
import { logServerAction, withServerTiming } from "@/lib/server/logging/logger";
import * as systemd from "@/lib/server/platform/systemd";
import { isAvailable as isBinaryAvailable } from "@/lib/server/platform/process";
import { readUpdateChannel, withLockedUpdateChannel, writeUpdateChannel } from "@/lib/server/modules/system/update-channel-repository";
import type {
  SystemUpdateApplyAcceptedResponse,
  SystemUpdateChannel,
  SystemUpdateChannelSettings,
  SystemUpdateLog,
  SystemUpdateStatus,
} from "@/lib/shared/contracts/system";


const DEFAULT_REPO_URL = process.env.HOMEIO_REPO_URL ?? "https://github.com/doctor-io/homeio.git";
const UPDATE_LOG_PATH =
  process.env.HOMEIO_UPDATE_LOG_PATH ?? "/var/log/homeio-self-update.log";

/**
 * Written to the log before each run. The script appends, so the file holds
 * every update this machine has ever done; the marker is what lets a reader
 * start at the current one instead of replaying history.
 */
const UPDATE_LOG_MARKER = "=== homeio update";

/**
 * How far back to read when no offset is given. Enough for a whole update —
 * they run to a few hundred lines — without loading a log that has been
 * growing since the machine was installed.
 */
const UPDATE_LOG_TAIL_BYTES = 256 * 1024;

const RELEASE_TAG = /^v?\d{1,3}\.\d{1,3}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,32})?$/;
const GITHUB_API_HEADERS = {
  Accept: "application/vnd.github+json",
  "User-Agent": "homeio-update-check",
};
// GitHub allows 60 unauthenticated API calls an hour per IP, and every desktop
// and Settings load asks for the update status. A release a day late is fine;
// a Settings page that fails because GitHub rate-limited us is not.
const LATEST_VERSION_TTL_MS = 60 * 60 * 1000;
// After a failed check with nothing known yet, wait before asking again:
// retrying on every load keeps a rate-limited IP rate-limited.
const FAILED_CHECK_BACKOFF_MS = 5 * 60 * 1000;

type LatestVersion = {
  version: string | null;
  /** When GitHub was actually asked, which is not now when the answer is cached. */
  checkedAt: string;
};

const latestVersionCache = new Map<string, LatestVersion & { expiresAt: number }>();
const latestVersionInFlight = new Map<string, Promise<LatestVersion>>();
const latestVersionFailure = new Map<string, { error: unknown; retryAt: number }>();

export class SystemUpdateConflictError extends Error {
  override name = "SystemUpdateConflictError";
}

/**
 * A server that sets HOMEIO_REPO_BRANCH follows that branch, as before.
 * Everyone else follows published releases, so an update is only offered once
 * its GitHub release and Docker image exist, not the moment a PR lands on main.
 */
function configuredRepoBranch() {
  return process.env.HOMEIO_REPO_BRANCH?.trim() || null;
}

function parseGitHubRepository(repositoryUrl: string) {
  const url = new URL(repositoryUrl.replace(/\.git$/i, ""));

  if (url.hostname !== "github.com") {
    throw new Error("Unsupported repository host for Homeio update checks");
  }

  const [owner, repo] = url.pathname.replace(/^\//, "").split("/");
  if (!owner || !repo) {
    throw new Error("Invalid Homeio repository URL");
  }

  return { owner, repo };
}

function updateChannelDisabledReason() {
  if (configuredRepoBranch()) return "This server follows the branch configured in HOMEIO_REPO_BRANCH.";
  if (isContainerRuntime()) return "Docker installations follow their image tag.";
  return null;
}

const BETA_BUILD_REASON = "Beta versions receive every beta until the stable release.";

/**
 * A beta build follows Beta whatever is saved: on Stable it would wait for the
 * final release and never get the next beta. Once a stable version is
 * installed, the saved channel applies again.
 */
async function isBetaBuild() {
  return prerelease(await readCurrentVersion()) !== null;
}

export async function getSystemUpdateChannel(): Promise<SystemUpdateChannelSettings> {
  const disabledReason = updateChannelDisabledReason();
  if (disabledReason) return { channel: "stable", disabledReason };
  if (await isBetaBuild()) return { channel: "beta", disabledReason: BETA_BUILD_REASON };
  return { channel: await readUpdateChannel(), disabledReason: null };
}

export async function setSystemUpdateChannel(channel: SystemUpdateChannel): Promise<SystemUpdateChannelSettings> {
  const disabledReason = updateChannelDisabledReason() ?? ((await isBetaBuild()) ? BETA_BUILD_REASON : null);
  if (disabledReason) throw new SystemUpdateConflictError(disabledReason);
  await writeUpdateChannel(channel);
  return { channel, disabledReason };
}

export function compareVersions(left: string, right: string) {
  const leftVersion = valid(left.trim());
  const rightVersion = valid(right.trim());
  return leftVersion && rightVersion ? compare(leftVersion, rightVersion) : 0;
}

async function readCurrentVersion() {
  const packageJsonPath = path.join(process.cwd(), "package.json");
  const raw = await readFile(packageJsonPath, "utf8");
  const parsed = JSON.parse(raw) as { version?: string };
  return parsed.version?.trim() || "unknown";
}

export function buildRemotePackageJsonUrl(
  repositoryUrl = DEFAULT_REPO_URL,
  branch = configuredRepoBranch() ?? "main",
) {
  const { owner, repo } = parseGitHubRepository(repositoryUrl);
  return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/package.json`;
}

export function buildRemotePackageJsonApiUrl(
  repositoryUrl = DEFAULT_REPO_URL,
  branch = configuredRepoBranch() ?? "main",
) {
  const { owner, repo } = parseGitHubRepository(repositoryUrl);
  return `https://api.github.com/repos/${owner}/${repo}/contents/package.json?ref=${encodeURIComponent(branch)}`;
}

export function buildLatestReleaseApiUrl(repositoryUrl = DEFAULT_REPO_URL) {
  const { owner, repo } = parseGitHubRepository(repositoryUrl);
  return `https://api.github.com/repos/${owner}/${repo}/releases/latest`;
}

function versionTag(value: unknown) {
  const tag = typeof value === "string" ? value.trim() : "";
  return RELEASE_TAG.test(tag) && valid(tag) ? tag : null;
}

async function fetchBranchVersion(branch: string) {
  const response = await fetch(buildRemotePackageJsonApiUrl(DEFAULT_REPO_URL, branch), {
    cache: "no-store",
    headers: GITHUB_API_HEADERS,
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch Homeio version metadata (${response.status})`);
  }

  const parsed = (await response.json()) as { content?: string; encoding?: string };
  if (parsed.encoding !== "base64" || typeof parsed.content !== "string") {
    throw new Error("Remote Homeio package metadata did not include decodable content");
  }

  const packageJson = JSON.parse(Buffer.from(parsed.content, "base64").toString("utf8")) as {
    version?: string;
  };

  if (typeof packageJson.version !== "string" || packageJson.version.trim().length === 0) {
    throw new Error("Remote Homeio package metadata did not include a version");
  }

  return packageJson.version.trim();
}

/** The tag of the release GitHub marks as Latest, or null before the first release. */
async function fetchLatestReleaseTag() {
  const response = await fetch(buildLatestReleaseApiUrl(), {
    cache: "no-store",
    headers: GITHUB_API_HEADERS,
  });

  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Failed to fetch the latest Homeio release (${response.status})`);
  }

  const parsed = (await response.json()) as { tag_name?: unknown };
  // The tag becomes a git ref for update.sh, so only accept a version tag.
  const tag = versionTag(parsed.tag_name);
  if (!tag || prerelease(tag)) {
    throw new Error("The latest Homeio release does not have a version tag for a stable release");
  }

  return tag;
}

async function fetchBetaReleaseTag() {
  const { owner, repo } = parseGitHubRepository(DEFAULT_REPO_URL);
  const endpoint = `https://api.github.com/repos/${owner}/${repo}/releases`;
  let latest: string | null = null;
  for (let page = 1; ; page += 1) {
    const response = await fetch(`${endpoint}?per_page=100&page=${page}`, {
      cache: "no-store",
      headers: GITHUB_API_HEADERS,
    });
    if (response.status === 404) return latest;
    if (!response.ok) {
      throw new Error(`Failed to fetch Homeio releases (${response.status})`);
    }
    const releases = await response.json();
    if (!Array.isArray(releases)) throw new Error("Invalid Homeio releases response");

    for (const release of releases) {
      if (release?.draft !== false) continue;
      const tag = versionTag(release.tag_name);
      if (!tag || release.prerelease !== (prerelease(tag) !== null)) continue;
      if (latest === null || compare(tag, latest) > 0) latest = tag;
    }
    if (!response.headers.get("link")?.includes('rel="next"')) return latest;
  }
}

function fetchReleaseTag(channel: SystemUpdateChannel) {
  return channel === "beta" ? fetchBetaReleaseTag() : fetchLatestReleaseTag();
}

/**
 * The latest version, remembered for an hour. When GitHub cannot be reached the
 * last known answer is served instead of an error, unless the caller asked for
 * a fresh check (the "Check now" button), which must report the failure.
 */
async function getLatestVersion({ refresh = false } = {}): Promise<LatestVersion> {
  const branch = configuredRepoBranch();
  const { channel } = await getSystemUpdateChannel();
  const source = branch ? `branch:${branch}` : `release:${channel}`;
  const cached = latestVersionCache.get(source);
  if (!refresh && cached && cached.expiresAt > Date.now()) return cached;
  const failure = latestVersionFailure.get(source);
  if (!refresh && !cached && failure && failure.retryAt > Date.now()) throw failure.error;
  // Desktops opening together share one GitHub call.
  const inFlight = latestVersionInFlight.get(source);
  if (!refresh && inFlight) return inFlight;

  const lookup = (branch ? fetchBranchVersion(branch) : fetchReleaseTag(channel))
    .then((versionOrTag) => {
      latestVersionFailure.delete(source);
      const version = branch ? versionOrTag : versionOrTag?.replace(/^v/i, "") ?? null;
      const entry = {
        version,
        checkedAt: new Date().toISOString(),
        expiresAt: Date.now() + LATEST_VERSION_TTL_MS,
      };
      latestVersionCache.set(source, entry);
      return entry;
    })
    .catch((error: unknown) => {
      if (!cached) latestVersionFailure.set(source, { error, retryAt: Date.now() + FAILED_CHECK_BACKOFF_MS });
      if (refresh || !cached) throw error;
      logServerAction({
        level: "warn",
        layer: "service",
        action: "system.updates.latest.stale",
        status: "error",
        error,
        message: "Could not check GitHub for updates; serving the last known version",
      });
      return cached;
    })
    .finally(() => {
      if (latestVersionInFlight.get(source) === lookup) latestVersionInFlight.delete(source);
    });
  if (!refresh) latestVersionInFlight.set(source, lookup);
  return lookup;
}

export function resetUpdateStatusCacheForTests() {
  latestVersionCache.clear();
  latestVersionInFlight.clear();
  latestVersionFailure.clear();
}

export async function getSystemUpdateStatus(
  options: { refresh?: boolean } = {},
): Promise<SystemUpdateStatus> {
  return withServerTiming(
    {
      layer: "service",
      action: "system.updates.status.get",
    },
    async () => {
      const currentVersion = await readCurrentVersion();
      const { version: latestVersion, checkedAt } = await getLatestVersion(options);

      return {
        currentVersion,
        latestVersion,
        updateAvailable: latestVersion !== null && compareVersions(latestVersion, currentVersion) > 0,
        checkedAt,
        canSelfUpdate: !isContainerRuntime(),
      };
    },
  );
}

function shellEscape(value: string) {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

export function isContainerRuntime(): boolean {
  if (process.env.HOMEIO_CONTAINER === "true" || process.env.DOCKER === "true") {
    return true;
  }
  try {
    if (existsSync("/.dockerenv")) {
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

export async function scheduleSystemUpdate(expectedVersion?: string): Promise<SystemUpdateApplyAcceptedResponse> {
  if (isContainerRuntime()) {
    throw new Error(
      "Homeio is running in a Docker container. In-app self-update via systemd is disabled. Please update your container using: docker compose pull && docker compose up -d",
    );
  }

  const updateScriptPath = path.join(process.cwd(), "scripts", "update.sh");

  try {
    await stat(updateScriptPath);
  } catch {
    throw new Error(`Update script not found at ${updateScriptPath}. Cannot schedule Homeio update.`);
  }

  if (!(await isBinaryAvailable("systemd-run"))) {
    throw new Error(
      "systemd-run is not available on this host. Automated in-app update requires systemd. Please update Homeio manually or via git pull.",
    );
  }

  const branch = configuredRepoBranch();
  if (branch) return launchSystemUpdate(updateScriptPath, branch);

  const { channel } = await getSystemUpdateChannel();
  const targetRef = await fetchReleaseTag(channel);
  const currentVersion = await readCurrentVersion();

  // A settings save must wait until systemd accepts this release, or win the
  // lock first and cause the stale request to fail without starting an update.
  const betaBuild = await isBetaBuild();
  return withLockedUpdateChannel(async (savedChannel) => {
    const currentChannel = betaBuild ? "beta" : savedChannel;
    if (currentChannel !== channel) {
      throw new SystemUpdateConflictError("The update channel has changed. Check for updates again.");
    }
    if (!targetRef) {
      throw new Error("There is no published Homeio release to update to yet.");
    }
    const targetVersion = targetRef.replace(/^v/i, "");
    if (expectedVersion !== undefined && targetVersion !== expectedVersion) {
      throw new SystemUpdateConflictError("The available version has changed. Check for updates again.");
    }
    if (compareVersions(targetVersion, currentVersion) <= 0) {
      throw new SystemUpdateConflictError("There is no newer Homeio version in the selected update channel.");
    }
    return launchSystemUpdate(updateScriptPath, targetRef);
  });
}

async function launchSystemUpdate(updateScriptPath: string, targetRef: string): Promise<SystemUpdateApplyAcceptedResponse> {
  // Check immediately before launching, while release-mode requests hold the
  // settings row lock. Another update may have started during the GitHub lookup.
  try {
    const running = await systemd.listUnits("homeio-self-update-*.service", [
      "activating",
      "active",
    ]);
    if (running.length > 0) {
      throw new Error("A system update is already in progress. Wait for it to complete before starting another.");
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("A system update")) {
      throw error;
    }
    // systemctl failure is non-fatal — proceed with scheduling
  }

  const unitName = `homeio-self-update-${Date.now()}`;
  // The marker goes in before the script does, so a reader that attaches late
  // — which is every reader, since the page reloads when the service restarts
  // — can still find where this run started.
  const marker = `${UPDATE_LOG_MARKER} ${unitName} ===`;
  const command = [
    "mkdir -p /var/log",
    `echo ${shellEscape(marker)} >> ${shellEscape(UPDATE_LOG_PATH)}`,
    "sleep 2",
    `${shellEscape(updateScriptPath)} >> ${shellEscape(UPDATE_LOG_PATH)} 2>&1`,
  ].join("; ");

  logServerAction({
    layer: "service",
    action: "system.updates.apply.schedule",
    status: "info",
    message: "Scheduling Homeio update",
    meta: {
      unitName,
      updateScriptPath,
      targetRef,
    },
  });

  // systemd-run starts a transient unit with a minimal environment. Without
  // HOME, `go build` fails ("GOCACHE is not defined and neither $XDG_CACHE_HOME
  // nor $HOME are defined"); without /usr/local/go on PATH the build can't find
  // the toolchain at all. Set both explicitly so update.sh runs the same way it
  // would in an interactive root shell.
  await systemd.runDetachedCommand(command, {
    unit: unitName,
    flags: ["--quiet", "--collect"],
    properties: [
      "Type=exec",
      "KillMode=control-group",
      "TimeoutStopSec=30s",
      "SendSIGKILL=yes",
      // Out of memory, the kernel kills npm or the build. By default systemd
      // then stops the whole unit, before update.sh can go back (#106).
      "OOMPolicy=continue",
      // Killed all the same: finish now, not at the next boot. After a normal
      // failure the resume file is gone and this does nothing.
      "OnFailure=homeio-update-resume.service",
    ],
    env: {
      HOME: "/root",
      PATH: "/usr/local/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      // update.sh defaults to main. Without this it would install whatever main
      // holds rather than the version the update check announced.
      HOMEIO_REPO_BRANCH: targetRef,
      HOMEIO_REPO_URL: DEFAULT_REPO_URL,
    },
  });

  return {
    action: "update",
    accepted: true,
  };
}

/** Whether a transient update unit is still activating or active. */
export async function isUpdateRunning(): Promise<boolean> {
  try {
    const units = await systemd.listUnits("homeio-self-update-*.service", [
      "activating",
      "active",
    ]);
    return units.length > 0;
  } catch {
    // systemctl being unavailable says nothing about the update itself. The
    // caller shows lines either way; "not running" only stops the polling, and
    // the log ending is the better signal for that.
    return false;
  }
}

/**
 * The update log from `fromOffset`, or from the current run when none is given.
 *
 * The offset travels to the caller and back rather than living here, because
 * the thing being watched restarts the process doing the watching: by the time
 * the browser reconnects, any position this module had held is gone.
 */
export async function readUpdateLog(fromOffset?: number): Promise<SystemUpdateLog> {
  const running = await isUpdateRunning();

  if (isContainerRuntime()) {
    return {
      lines: [],
      nextOffset: 0,
      running: false,
      available: false,
      unavailableReason:
        "Homeio runs in a container here, where the in-app updater is disabled. Update with `docker compose pull && docker compose up -d`, and follow `docker compose logs -f`.",
    };
  }

  let size: number;
  try {
    size = (await stat(/* turbopackIgnore: true */ UPDATE_LOG_PATH)).size;
  } catch {
    return {
      lines: [],
      nextOffset: 0,
      running,
      available: false,
      unavailableReason: "No update has been run on this server yet.",
    };
  }

  // A log that shrank was rotated or truncated under us; the held offset now
  // points into a different file, so start over rather than read garbage.
  const held = typeof fromOffset === "number" && fromOffset >= 0 && fromOffset <= size
    ? fromOffset
    : undefined;

  const start = held ?? Math.max(0, size - UPDATE_LOG_TAIL_BYTES);

  if (start >= size) {
    return { lines: [], nextOffset: size, running, available: true, unavailableReason: null };
  }

  let text: string;
  try {
    const handle = await open(/* turbopackIgnore: true */ UPDATE_LOG_PATH, "r");
    try {
      const buffer = Buffer.alloc(size - start);
      await handle.read(buffer, 0, buffer.length, start);
      text = buffer.toString("utf8");
    } finally {
      await handle.close();
    }
  } catch (error) {
    logServerAction({
      level: "warn",
      layer: "service",
      action: "system.updates.log.read",
      status: "error",
      message: "Could not read the update log",
      error,
    });
    return {
      lines: [],
      nextOffset: held ?? 0,
      running,
      available: false,
      unavailableReason: "The update log could not be read.",
    };
  }

  let lines = text.split("\n");

  // Only when starting fresh: drop everything before the last marker so the
  // caller sees this update rather than every update the machine has done.
  if (held === undefined) {
    const lastMarker = lines.findLastIndex((line) => line.startsWith(UPDATE_LOG_MARKER));
    if (lastMarker >= 0) lines = lines.slice(lastMarker + 1);
  }

  return {
    lines: lines.map((line) => line.trimEnd()).filter((line) => line.length > 0),
    nextOffset: size,
    running,
    available: true,
    unavailableReason: null,
  };
}
