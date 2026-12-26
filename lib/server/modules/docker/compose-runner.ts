import "server-only";

import { readdirSync, statSync } from "node:fs";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { serverEnv } from "@/lib/server/env";
import {
  summarizeContainers,
  toContainerHealth,
  type AppConditionSummary,
} from "@/lib/shared/app-condition";
import { logServerAction, withServerTiming } from "@/lib/server/logging/logger";
import { applyBindMountOwnershipOverrides } from "@/lib/server/modules/docker/app-data-ownership";
import {
  collectComposeStorageReferences,
  collectMaterializationDirectories,
  interpolateComposeVariables,
  isPathWithinRoot,
  normalizeComposeStorageBindings,
  resolveComposeBindMountOwnershipOverrides,
  type ComposeStorageMappingStrategy,
} from "@/lib/server/modules/docker/compose-volumes";
import {
  ensureDataRootDirectories,
  resolveStoreAppDataRoot,
  resolveStoreStacksRoot,
} from "@/lib/server/storage/data-root";
import { parseEnvFileContent } from "@/lib/shared/env-file";
import * as dockerPlatform from "@/lib/server/platform/docker";
import { ProcessError } from "@/lib/server/platform/process";
import { portConflictMessage } from "@/lib/server/modules/docker/port-conflict";
import { writeFileAtomic } from "@/lib/server/storage/write-file-atomic";


type ComposeCommandInput = {
  composePath: string;
  envPath: string;
  stackName: string;
  args: string[];
  timeoutMs?: number;
};

/**
 * A download takes as long as the image and the connection make it take. This
 * only frees the app when one never ends, so it is far above any normal install.
 */
const PULL_TIMEOUT_MS = 2 * 60 * 60_000;

export type MaterializedStack = {
  stackDir: string;
  composePath: string;
  envPath: string;
  stackName: string;
  webUiPort: number | null;
};


function sanitizeSegment(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function sanitizeStackName(appId: string, displayName?: string) {
  const source = displayName && displayName.trim().length > 0 ? displayName : appId;
  const sanitized = sanitizeSegment(source);

  if (!sanitized) {
    return `app-${Date.now()}`;
  }

  return sanitized.slice(0, 63);
}

function serializeEnvFile(env: Record<string, string>) {
  return Object.keys(env)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => `${key}=${env[key] ?? ""}`)
    .join("\n");
}


export function applyWebUiPortOverride(composeContent: string, webUiPort: number) {
  const lines = composeContent.split("\n");
  let replaced = false;

  const updated = lines.map((line) => {
    if (replaced) return line;

    // Short form `- "8000:80"`, or the long form's `published: "8000"` most CasaOS templates use.
    const match =
      line.match(/^(\s*-\s*["']?)(\d+)(:\d+(?::\d+)?(?:\/[a-z]+)?["']?\s*)$/i) ??
      line.match(/^(\s*published:\s*["']?)(\d+)(["']?\s*(?:#.*)?)$/);
    if (!match) return line;

    replaced = true;
    return `${match[1]}${webUiPort}${match[3]}`;
  });

  // Some stacks (for example `network_mode: host`) intentionally do not publish ports.
  // In that case keep compose as-is and persist the port in installed stack metadata.
  if (!replaced) {
    return composeContent;
  }

  return updated.join("\n");
}


/** Where CasaOS templates write app data, whatever this server's own folder is. */
const CASAOS_APP_DATA_ROOT = "/DATA/AppData";

function isFilled(entry: string) {
  try {
    return statSync(entry).isDirectory() ? readdirSync(entry).length > 0 : true;
  } catch {
    return false;
  }
}

export async function materializeInlineStackFiles(input: {
  appId: string;
  stackName: string;
  composeContent: string;
  env: Record<string, string>;
  webUiPort: number | null;
  storageMappingStrategy?: ComposeStorageMappingStrategy;
  /** The app's own data folder; the default one when not given. */
  appDataRoot?: string;
}) {
  let composeContent = input.composeContent;
  if (input.webUiPort !== null) {
    composeContent = applyWebUiPortOverride(composeContent, input.webUiPort);
  }

  await ensureDataRootDirectories();
  const stacksRoot = resolveStoreStacksRoot();
  const defaultAppDataRoot = resolveStoreAppDataRoot();
  const appDataRoot = input.appDataRoot ?? defaultAppDataRoot;
  const normalized = normalizeComposeStorageBindings(composeContent, stacksRoot, appDataRoot, {
    appId: input.appId,
    strategy: input.storageMappingStrategy,
    otherAppDataRoots: [CASAOS_APP_DATA_ROOT, defaultAppDataRoot].filter((root) => root !== appDataRoot),
    hasData: isFilled,
  });
  const ownershipOverrides = resolveComposeBindMountOwnershipOverrides(normalized.composeContent, {
    ...input.env,
    AppID: input.appId,
  });
  const directoriesToEnsure = collectMaterializationDirectories(
    normalized.bindMountDirectories,
    ownershipOverrides,
  );

  const stackDir = path.join(stacksRoot, input.appId);
  const composePath = path.join(stackDir, "docker-compose.yml");
  const envPath = path.join(stackDir, ".env");

  await mkdir(stackDir, { recursive: true });
  await Promise.all(
    Array.from(directoriesToEnsure).map((directoryPath) =>
      mkdir(directoryPath, { recursive: true }),
    ),
  );
  await applyBindMountOwnershipOverrides(ownershipOverrides);
  await writeFileAtomic(composePath, normalized.composeContent);
  await writeFileAtomic(envPath, serializeEnvFile(input.env));

  return {
    stackDir,
    composePath,
    envPath,
    stackName: input.stackName,
    webUiPort: input.webUiPort,
  } satisfies MaterializedStack;
}

async function runComposeCommand(input: ComposeCommandInput) {
  return withServerTiming(
    {
      layer: "system",
      action: "store.compose.exec",
      meta: {
        stackName: input.stackName,
        args: input.args,
      },
    },
    async () => {
      // The spawn below runs with the stack directory as its cwd, and Node
      // reports a missing cwd as `spawn docker ENOENT` — a message that names
      // the binary and sends people hunting for a broken Docker install. The
      // stack directory disappears whenever a database is restored ahead of the
      // files it describes, so check it and say what is actually wrong.
      const stackDir = path.dirname(input.composePath);
      const composeFileExists = await stat(input.composePath)
        .then((entry) => entry.isFile())
        .catch(() => false);

      if (!composeFileExists) {
        throw new Error(
          `The files for this app are missing: ${input.composePath} does not exist. ` +
            `Homeio still has a record of it, but there is nothing on disk to act on.`,
        );
      }

      const timeoutMs = input.timeoutMs ?? serverEnv.DOCKER_COMPOSE_TIMEOUT_MS;
      const { stdout } = await dockerPlatform
        .compose(
          {
            composePath: input.composePath,
            envPath: input.envPath,
            projectName: input.stackName,
            cwd: stackDir,
            timeoutMs,
            // Buffer cap protects against runaway compose output on Pi where
            // a stuck `docker compose logs` could exhaust memory.
            maxBuffer: 10 * 1024 * 1024,
          },
          input.args,
        )
        .catch((err: unknown) => {
        // The platform wrapper has already worked out whether this was a
        // timeout; what is left here is turning Docker's own words into
        // something the operator can act on.
        const errorObject = err as { stderr?: string };
        const timedOut = err instanceof ProcessError && err.timedOut;
        if (timedOut) {
          throw new Error(
            `Docker compose command timed out after ${Math.round(timeoutMs / 1000)}s. ` +
              `Check Docker daemon status and network connectivity, then retry.`,
          );
        }

        // Extract Docker's stderr for a more meaningful error message.
        const stderr =
          typeof errorObject.stderr === "string"
            ? errorObject.stderr.trim()
            : "";

        // Detect hardware device requirements not present on this host
        // (e.g. Raspberry Pi GPU /dev/vcsm in some CasaOS templates).
        const deviceMatch = stderr.match(
          /adding custom device "([^"]+)".*no such file or directory/i,
        );
        if (deviceMatch) {
          throw new Error(
            `This app requires a hardware device (${deviceMatch[1]}) that is not available on this host. ` +
              `The app template is designed for specific hardware (e.g. Raspberry Pi). ` +
              `You can edit the app's compose file to remove the device requirement if it is optional.`,
          );
        }

        const portConflict = portConflictMessage(stderr);
        if (portConflict) {
          throw new Error(portConflict);
        }

        // For all other failures, surface Docker's stderr so the user sees
        // the real reason instead of a generic "Command failed" message.
        if (stderr) {
          throw new Error(stderr);
        }

        throw err;
      });

      return stdout;
    },
  );
}

export async function extractComposeImages(input: {
  composePath: string;
  envPath: string;
  stackName: string;
}) {
  const stdout = await runComposeCommand({
    ...input,
    args: ["config", "--images"],
  });

  return Array.from(
    new Set(
      stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    ),
  );
}

export async function runComposePull(input: {
  composePath: string;
  envPath: string;
  stackName: string;
}) {
  await runComposeCommand({
    ...input,
    // Quiet: hours of progress lines would go over maxBuffer, which kills the pull.
    args: ["pull", "--quiet"],
    timeoutMs: Math.max(PULL_TIMEOUT_MS, serverEnv.DOCKER_COMPOSE_TIMEOUT_MS),
  });
}

export async function runComposeUp(input: {
  composePath: string;
  envPath: string;
  stackName: string;
}) {
  await runComposeCommand({
    ...input,
    args: ["up", "-d"],
  });
}

export async function runComposeDown(input: {
  composePath: string;
  envPath: string;
  stackName: string;
  removeVolumes?: boolean;
}) {
  const args = ["down"];
  if (input.removeVolumes) {
    args.push("-v");
  }

  await runComposeCommand({
    ...input,
    args,
  });
}

export async function runComposeStart(input: {
  composePath: string;
  envPath: string;
  stackName: string;
}) {
  await runComposeCommand({
    ...input,
    args: ["start"],
  });
}

export async function runComposeStop(input: {
  composePath: string;
  envPath: string;
  stackName: string;
}) {
  await runComposeCommand({
    ...input,
    args: ["stop"],
  });
}

export async function runComposeRestart(input: {
  composePath: string;
  envPath: string;
  stackName: string;
}) {
  await runComposeCommand({
    ...input,
    args: ["restart"],
  });
}

export async function getComposeStatus(input: {
  composePath: string;
  envPath: string;
  stackName: string;
}): Promise<"running" | "partial" | "paused" | "stopped" | "unknown"> {
  const info = await getComposeRuntimeInfo(input);
  return info.status;
}

type ComposePsEntry = {
  State?: string;
  Name?: string;
  ExitCode?: number;
  Health?: string;
};

function parseComposePsOutput(stdout: string) {
  const trimmed = stdout.trim();
  if (!trimmed) return [] as ComposePsEntry[];

  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter((entry): entry is ComposePsEntry => {
          return Boolean(entry && typeof entry === "object");
        });
      }
    } catch {
      // fallback to line-delimited parser
    }
  }

  return trimmed
    .split("\n")
    .map((line) => {
      try {
        return JSON.parse(line) as ComposePsEntry;
      } catch {
        return null;
      }
    })
    .filter((entry): entry is ComposePsEntry => entry !== null);
}

export async function getComposeRuntimeInfo(input: {
  composePath: string;
  envPath: string;
  stackName: string;
}): Promise<{
  status: "running" | "partial" | "paused" | "stopped" | "unknown";
  lifecycleStatus: "running" | "paused" | "restarting" | "stopped" | "unknown";
  containerNames: string[];
  primaryContainerName: string | null;
  condition: AppConditionSummary;
}> {
  try {
    // -a includes stopped containers, so a crash shows up with its exit code
    // instead of looking like a clean stop.
    const stdout = await runComposeCommand({
      ...input,
      args: ["ps", "-a", "--format", "json"],
    });

    const allContainers = stdout.trim() ? parseComposePsOutput(stdout) : [];
    const condition = summarizeContainers(
      allContainers.map((entry) => ({
        state: entry.State ?? "",
        exitCode: typeof entry.ExitCode === "number" ? entry.ExitCode : null,
        health: toContainerHealth(entry.Health),
      })),
    );

    // status and lifecycleStatus keep their meaning from before -a: they are
    // computed from the containers that are up, not the stopped ones.
    const containers = allContainers.filter(
      (entry) => !["exited", "created", "dead"].includes((entry.State ?? "").trim().toLowerCase()),
    );

    if (containers.length === 0) {
      return {
        status: "stopped",
        lifecycleStatus: "stopped",
        containerNames: [],
        primaryContainerName: null,
        condition,
      };
    }

    const normalizedStates = containers.map((container) =>
      (container.State ?? "").trim().toLowerCase(),
    );
    const allRunning = normalizedStates.every((state) => state === "running");
    const anyRunning = containers.some((c) => c.State === "running");
    const anyPaused = normalizedStates.some((state) => state === "paused");
    const anyRestarting = normalizedStates.some((state) => state.includes("restart"));
    const containerNames = containers
      .map((c) => c.Name?.trim() ?? "")
      .filter((name) => name.length > 0);
    const primaryRunning = containers.find((c) => c.State === "running" && c.Name);
    const primaryPaused = containers.find((c) => c.State === "paused" && c.Name);
    const primaryContainerName =
      primaryRunning?.Name?.trim() ??
      primaryPaused?.Name?.trim() ??
      containerNames[0] ??
      null;

    const status = allRunning ? "running" : anyRunning ? "partial" : anyPaused ? "paused" : "stopped";
    const lifecycleStatus = allRunning || anyRunning
      ? "running"
      : anyPaused
        ? "paused"
        : anyRestarting
          ? "restarting"
          : "stopped";

    return {
      status,
      lifecycleStatus,
      containerNames,
      primaryContainerName,
      condition,
    };
  } catch {
    return {
      status: "unknown",
      lifecycleStatus: "unknown",
      containerNames: [],
      primaryContainerName: null,
      condition: { condition: "unknown", exitCode: null },
    };
  }
}

/** A file's content, or null when it does not exist. Any other read error is thrown. */
async function readFileIfExists(filePath: string) {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return null;
  }
}

const sortedPaths = (values: Set<string>) => Array.from(values).sort((a, b) => a.localeCompare(b));

/**
 * The bind-mount folders and named volumes an uninstall removes. Read with the
 * stack's .env applied when that finds any, since `${APP_DATA}/x` only resolves
 * to a real folder once interpolated; the raw compose otherwise.
 */
function resolveCleanupTargets(composeContent: string, env: Record<string, string>, roots: string[]) {
  const raw = collectComposeStorageReferences(composeContent, roots);
  const interpolated = collectComposeStorageReferences(interpolateComposeVariables(composeContent, env), roots);
  return {
    bindMountDirectories: sortedPaths(
      interpolated.bindMountDirectories.size > 0 ? interpolated.bindMountDirectories : raw.bindMountDirectories,
    ),
    namedVolumeSources: sortedPaths(
      interpolated.namedVolumeSources.size > 0 ? interpolated.namedVolumeSources : raw.namedVolumeSources,
    ),
  };
}

/** Only a docker-compose file's own folder inside a stacks root (or a CasaOS Apps folder) is ever deleted. */
function isRemovableStackDir(composePath: string, stacksRoot: string) {
  const stackDir = path.resolve(path.dirname(composePath));
  const root = path.resolve(stacksRoot);
  const composeFileName = path.basename(composePath).toLowerCase();
  const isComposeStackFile = composeFileName === "docker-compose.yml" || composeFileName === "docker-compose.yaml";
  const isKnownStackDirectory =
    isPathWithinRoot(stackDir, root) || path.basename(path.dirname(stackDir)) === "Apps";
  return isComposeStackFile && stackDir !== root && isKnownStackDirectory;
}

export async function cleanupComposeDataOnUninstall(input: {
  composePath: string;
  removeVolumes?: boolean;
  /** The app's own data folder; the default one when not given. */
  appDataRoot?: string | null;
}) {
  const cleanupSummary: {
    bindMountDirectories: string[];
    namedVolumeSources: string[];
    removedStackDir: string | null;
    composeMissing: boolean;
  } = {
    bindMountDirectories: [],
    namedVolumeSources: [],
    removedStackDir: null,
    composeMissing: false,
  };

  await withServerTiming(
    {
      layer: "system",
      action: "store.compose.cleanup",
      meta: {
        composePath: input.composePath,
        removeVolumes: input.removeVolumes ?? false,
      },
      onSuccessMeta: () => ({
        removeVolumes: input.removeVolumes ?? false,
        bindMountDirectoryCount: cleanupSummary.bindMountDirectories.length,
        namedVolumeCount: cleanupSummary.namedVolumeSources.length,
        removedStackDir: cleanupSummary.removedStackDir,
        composeMissing: cleanupSummary.composeMissing,
      }),
    },
    async () => {
      const stacksRoot = resolveStoreStacksRoot();
      const appDataRoot = input.appDataRoot ?? resolveStoreAppDataRoot();
      const stackDir = path.dirname(input.composePath);
      const envPath = path.join(stackDir, ".env");
      const stackAppId = path.basename(stackDir);

      const composeContent = await readFileIfExists(input.composePath);
      cleanupSummary.composeMissing = composeContent === null;

      if (input.removeVolumes && composeContent !== null) {
        const envContent = await readFileIfExists(envPath);
        const interpolationEnv = {
          AppID: stackAppId,
          ...(envContent === null ? {} : parseEnvFileContent(envContent)),
        };
        const targets = resolveCleanupTargets(composeContent, interpolationEnv, [stacksRoot, appDataRoot]);
        cleanupSummary.bindMountDirectories = targets.bindMountDirectories;
        cleanupSummary.namedVolumeSources = targets.namedVolumeSources;

        logServerAction({
          layer: "system",
          action: "store.compose.cleanup.targets",
          status: "info",
          message: "Resolved compose cleanup targets",
          meta: {
            composePath: input.composePath,
            bindMountDirectories: cleanupSummary.bindMountDirectories,
            namedVolumeSources: cleanupSummary.namedVolumeSources,
          },
        });

        await Promise.all(
          cleanupSummary.bindMountDirectories.map((directoryPath) =>
            rm(directoryPath, {
              recursive: true,
              force: true,
            }),
          ),
        );

        for (const volumeName of cleanupSummary.namedVolumeSources) {
          try {
            await dockerPlatform.removeVolume(volumeName);
          } catch {
            // Best effort cleanup for legacy named volumes.
          }
        }

        // Also remove the app's root directory under appDataRoot (e.g. /DATA/AppData/<appId>).
        // Individual bind mount entries point to sub-directories, so the parent folder
        // remains unless we explicitly delete it.
        const appDataDir = path.join(appDataRoot, stackAppId);
        const normalizedAppDataDir = path.resolve(appDataDir);
        const normalizedAppDataRoot = path.resolve(appDataRoot);
        if (
          isPathWithinRoot(normalizedAppDataDir, normalizedAppDataRoot) &&
          normalizedAppDataDir !== normalizedAppDataRoot
        ) {
          await rm(normalizedAppDataDir, { recursive: true, force: true });
        }
      }

      if (isRemovableStackDir(input.composePath, stacksRoot)) {
        const normalizedStackDir = path.resolve(stackDir);
        await rm(normalizedStackDir, { recursive: true, force: true });
        cleanupSummary.removedStackDir = normalizedStackDir;
      }
    },
  );
}
