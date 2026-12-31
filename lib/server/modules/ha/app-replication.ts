import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
  mkdir, readFile, readdir, rename, rm, stat, writeFile,
} from "node:fs/promises";
import { request } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import yaml from "js-yaml";
import { z } from "zod";
import { dockerCall, dockerFailed } from "@/lib/server/modules/docker/engine";
import { dockerRequestOptions } from "@/lib/server/modules/docker/endpoint";
import { resolveInstalledComposePath } from "@/lib/server/modules/apps/installed-compose-path";
import { resolveStoreStacksRoot } from "@/lib/server/storage/data-root";
import { updateCopyProgress } from "./progress";
import { ClusterStateError } from "./state";

/**
 * Docker image + named-volume replication.
 *
 * Compose files, app settings and bind-mounted app data already travel
 * in the copied folders. Two things did not: the Docker images
 * themselves (a backup computer that had never pulled an app could not
 * start it after a switch, especially offline or for locally built /
 * private images) and named Docker volumes (copying used to block).
 *
 * Before capture (apps already paused), every installed app's service
 * images are exported with Docker's own save API into
 * `<stacks>/.homeio-ha-images/<image-id>.tar`, and every named volume
 * into `<stacks>/.homeio-ha-volumes/<hash>.tar` through a temporary
 * container archive read. Both folders are inside the copied app
 * stacks folder, so the existing verified, incremental checkpoint
 * carries them; unchanged archives are reused, not re-sent. A manifest
 * records image IDs, registry digests and archive hashes.
 *
 * On activation the archives are hash-checked, images are loaded and
 * verified by ID (then tagged to the compose reference), named volumes
 * are recreated from their archives, and only then are apps
 * redeployed. Nothing is faked: a missing image, a failed export or a
 * hash mismatch stops the copy/switch with the exact app and reason.
 */

export const HA_IMAGES_DIR = ".homeio-ha-images";
export const HA_VOLUMES_DIR = ".homeio-ha-volumes";

function conflict(reason: string, detail?: string): never {
  throw new ClusterStateError("conflict", reason, detail);
}

const imageEntrySchema = z.strictObject({
  appId: z.string().min(1).max(128),
  service: z.string().min(1).max(128),
  image: z.string().min(1).max(512),
  imageId: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  repoDigests: z.array(z.string().max(512)).max(32),
  archive: z.string().regex(/^[a-f0-9]{64}\.tar$/),
  archiveSha256: z.string().regex(/^[a-f0-9]{64}$/),
  archiveBytes: z.number().int().positive(),
});
const volumeEntrySchema = z.strictObject({
  appId: z.string().min(1).max(128),
  service: z.string().min(1).max(128),
  volume: z.string().min(1).max(255),
  archive: z.string().regex(/^[a-f0-9]{64}\.tar$/),
  archiveSha256: z.string().regex(/^[a-f0-9]{64}$/),
  archiveBytes: z.number().int().positive(),
});
const manifestSchema = z.strictObject({
  version: z.literal(1),
  images: z.array(imageEntrySchema).max(512),
  volumes: z.array(volumeEntrySchema).max(512),
});
export type HaAppReplicationManifest = z.infer<typeof manifestSchema>;

type StackLike = {
  appId: string;
  stackName: string;
  composePath: string;
  status: string;
  env?: Record<string, string>;
};

function interpolate(value: string, env: Record<string, string>): string | null {
  let unresolved = false;
  const out = value.replace(
    /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
    (_match, braced: string | undefined, fallback: string | undefined, plain: string | undefined) => {
      const name = braced ?? plain ?? "";
      if (env[name] !== undefined) return env[name];
      if (fallback !== undefined) return fallback;
      unresolved = true;
      return "";
    },
  );
  return unresolved ? null : out;
}

function parseEnvText(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (match) env[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
  }
  return env;
}

export type HaAppImageRef = { appId: string; service: string; image: string };
export type HaAppVolumeRef = {
  appId: string; service: string; volume: string; image: string;
};

/** Image + named-volume references from one compose document. Pure. */
export function appReplicationRefs(input: {
  appId: string;
  stackName: string;
  composeContent: string;
  env: Record<string, string>;
}): { images: HaAppImageRef[]; volumes: HaAppVolumeRef[] } {
  let parsed: Record<string, unknown> | null = null;
  try {
    const loaded = yaml.load(input.composeContent) as unknown;
    if (loaded && typeof loaded === "object" && !Array.isArray(loaded)) {
      parsed = loaded as Record<string, unknown>;
    }
  } catch { parsed = null; }
  const services = parsed?.services;
  if (!parsed || !services || typeof services !== "object" || Array.isArray(services)) {
    conflict("app-compose-unreadable", `app=${input.appId}`);
  }
  const topVolumes = parsed.volumes && typeof parsed.volumes === "object" &&
      !Array.isArray(parsed.volumes)
    ? parsed.volumes as Record<string, unknown> : {};
  const images: HaAppImageRef[] = [];
  const volumes: HaAppVolumeRef[] = [];
  for (const [service, raw] of Object.entries(services as Record<string, unknown>)) {
    const config = raw && typeof raw === "object" && !Array.isArray(raw)
      ? raw as Record<string, unknown> : {};
    const rawImage = typeof config.image === "string" ? config.image : null;
    const image = rawImage
      ? interpolate(rawImage, input.env)
      : `${input.stackName}-${service}`;
    if (!image) {
      conflict("app-image-unresolved", `app=${input.appId} service=${service}`);
    }
    images.push({ appId: input.appId, service, image });
    const mounts = Array.isArray(config.volumes) ? config.volumes : [];
    for (const entry of mounts) {
      let source: string | null = null;
      let type: string | null = null;
      if (typeof entry === "string") {
        const parts = entry.split(":");
        if (parts.length >= 2) source = parts[0];
      } else if (entry && typeof entry === "object") {
        const item = entry as Record<string, unknown>;
        type = typeof item.type === "string" ? item.type : null;
        source = typeof item.source === "string" ? item.source : null;
      }
      if (!source) continue; // anonymous volume: blocked by the dependency scan
      const resolved = interpolate(source, input.env);
      if (!resolved) continue;
      const isPath = resolved.startsWith("/") || resolved.startsWith("./") ||
        resolved.startsWith("../") || resolved.includes("/");
      if (isPath && type !== "volume") continue; // bind mount: copied folders / scan
      const declared = topVolumes[resolved];
      const declaredName = declared && typeof declared === "object" &&
          typeof (declared as Record<string, unknown>).name === "string"
        ? interpolate(String((declared as Record<string, unknown>).name), input.env)
        : null;
      const volume = declaredName ?? `${input.stackName}_${resolved}`;
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/.test(volume)) {
        conflict("app-volume-invalid", `app=${input.appId} volume=${volume}`);
      }
      volumes.push({ appId: input.appId, service, volume, image });
    }
  }
  return { images, volumes };
}

async function sha256File(
  file: string,
  onProgress?: (bytes: number) => void,
): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash("sha256");
  let bytes = 0;
  let lastReport = 0;
  for await (const chunk of createReadStream(file)) {
    const buffer = chunk as Buffer;
    bytes += buffer.length;
    hash.update(buffer);
    if (onProgress && bytes - lastReport >= 64 * 1024 * 1024) {
      lastReport = bytes;
      onProgress(bytes);
    }
  }
  onProgress?.(bytes);
  return { sha256: hash.digest("hex"), bytes };
}

function dockerStream(options: {
  path: string;
  method?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}): Promise<{ statusCode: number; stream: NodeJS.ReadableStream }> {
  return new Promise((resolve, reject) => {
    const req = request({
      ...dockerRequestOptions(),
      path: options.path,
      method: options.method ?? "GET",
      headers: { Host: "docker", ...(options.headers ?? {}) },
    }, (res) => resolve({ statusCode: res.statusCode ?? 0, stream: res }));
    req.setTimeout(options.timeoutMs ?? 2 * 60 * 60_000, () => {
      req.destroy(new Error("Docker API request timed out"));
    });
    req.on("error", reject);
    req.end();
  });
}

async function dockerDownloadToFile(apiPath: string, file: string): Promise<void> {
  const { statusCode, stream } = await dockerStream({ path: apiPath });
  if (statusCode >= 400) {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    conflict("docker-archive-failed",
      `docker=${statusCode} ${Buffer.concat(chunks).toString("utf8").slice(0, 160)}`);
  }
  await pipeline(stream, createWriteStream(file, { mode: 0o600 }));
}

async function dockerUploadFile(
  apiPath: string, file: string,
  onProgress?: (bytesSent: number, bytesTotal: number) => void,
): Promise<string> {
  const info = await stat(file);
  return new Promise((resolve, reject) => {
    const req = request({
      ...dockerRequestOptions(),
      path: apiPath,
      method: "POST",
      headers: {
        Host: "docker",
        "Content-Type": "application/x-tar",
        "Content-Length": info.size,
      },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(chunk as Buffer));
      res.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        if ((res.statusCode ?? 0) >= 400) {
          reject(new ClusterStateError("conflict", "docker-archive-failed",
            `docker=${res.statusCode} ${body.slice(0, 160)}`));
        } else resolve(body);
      });
    });
    // Idle timeout, not a flat 2 hours: a wedged Docker daemon fails
    // in minutes with an exact reason instead of looking stuck.
    req.setTimeout(10 * 60_000, () => req.destroy(
      new ClusterStateError("conflict", "docker-archive-failed",
        "Docker did not accept the app image for 10 minutes")));
    req.on("error", reject);
    const source = createReadStream(file);
    let sent = 0;
    let lastReport = 0;
    source.on("data", (chunk: string | Buffer) => {
      sent += chunk.length;
      if (onProgress && sent - lastReport >= 16 * 1024 * 1024) {
        lastReport = sent;
        onProgress(sent, info.size);
      }
    });
    source.pipe(req);
  });
}

type ImageInspect = {
  Id?: string;
  RepoDigests?: string[] | null;
  RepoTags?: string[] | null;
};

async function inspectImage(ref: string): Promise<ImageInspect | null> {
  const response = await dockerCall(
    `/images/${encodeURIComponent(ref)}/json`, { timeoutMs: 30_000 });
  if (response.statusCode === 404) return null;
  if (dockerFailed(response)) {
    conflict("app-image-inspect-failed", `image=${ref} docker=${response.statusCode}`);
  }
  try { return JSON.parse(response.body) as ImageInspect; }
  catch { return conflict("app-image-inspect-failed", `image=${ref}`); }
}

async function pullImage(ref: string): Promise<void> {
  const digestAt = ref.indexOf("@");
  const fromImage = digestAt > 0 ? ref : ref.replace(/:([^:/]+)$/, "");
  const tag = digestAt > 0 ? undefined : ref.match(/:([^:/]+)$/)?.[1];
  const query = new URLSearchParams({ fromImage });
  if (tag) query.set("tag", tag);
  const response = await dockerCall(`/images/create?${query.toString()}`, {
    method: "POST", timeoutMs: 2 * 60 * 60_000,
  });
  if (dockerFailed(response) || /"error"\s*:/.test(response.body)) {
    conflict("app-image-pull-failed",
      `image=${ref} docker=${response.statusCode} ${response.body.slice(0, 160)}`);
  }
}

async function ensureArchive(input: {
  directory: string;
  archive: string;
  known?: { archiveSha256: string; archiveBytes: number };
  produce: (tempFile: string) => Promise<void>;
}): Promise<{ archiveSha256: string; archiveBytes: number }> {
  await mkdir(input.directory, { recursive: true, mode: 0o700 });
  const file = path.join(input.directory, input.archive);
  const existing = await stat(file).catch(() => null);
  if (existing?.isFile() && existing.size > 0 && input.known &&
      existing.size === input.known.archiveBytes) {
    // Reuse without re-hashing a multi-GB image archive on every copy:
    // the checkpoint inventory hashes the archive into the signed
    // manifest, and the backup hash-checks it before loading. A
    // corrupted archive therefore still fails closed, just later.
    return { ...input.known };
  }
  const temp = path.join(input.directory, `.tmp-${randomUUID()}.tar`);
  try {
    await input.produce(temp);
    const hashed = await sha256File(temp);
    if (hashed.bytes === 0) conflict("docker-archive-failed", "empty archive");
    await rename(temp, file);
    return { archiveSha256: hashed.sha256, archiveBytes: hashed.bytes };
  } finally {
    await rm(temp, { force: true }).catch(() => undefined);
  }
}

async function readManifest(stacksRoot: string): Promise<HaAppReplicationManifest | null> {
  try {
    const raw = await readFile(
      path.join(stacksRoot, HA_IMAGES_DIR, "manifest.json"), "utf8");
    const parsed = manifestSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}

async function tempContainer(input: {
  image: string;
  volume: string;
  readOnly: boolean;
}): Promise<string> {
  const created = await dockerCall("/containers/create", {
    method: "POST",
    timeoutMs: 60_000,
    body: {
      Image: input.image,
      Cmd: ["true"],
      Labels: { "homeio.ha.volume-archive": "1" },
      HostConfig: {
        Binds: [`${input.volume}:/ha-volume${input.readOnly ? ":ro" : ""}`],
      },
    },
  });
  if (dockerFailed(created)) {
    conflict("app-volume-archive-failed",
      `volume=${input.volume} docker=${created.statusCode} ${created.body.slice(0, 160)}`);
  }
  const id = (JSON.parse(created.body) as { Id?: string }).Id;
  if (!id) conflict("app-volume-archive-failed", `volume=${input.volume}`);
  return id;
}

async function removeContainer(id: string): Promise<void> {
  await dockerCall(`/containers/${encodeURIComponent(id)}?force=true`, {
    method: "DELETE", timeoutMs: 60_000,
  }).catch(() => undefined);
}

/**
 * Export every installed app's images + named volumes into the copied
 * stacks folder. Caller has paused the apps. Returns the manifest.
 */
export async function prepareHaAppReplication(input?: {
  stacksRoot?: string;
  stacks?: StackLike[];
}): Promise<HaAppReplicationManifest> {
  const stacksRoot = input?.stacksRoot ?? resolveStoreStacksRoot();
  const stacks = input?.stacks ?? await (async () => {
    const { listInstalledStacksFromDb } = await import(
      "@/lib/server/modules/apps/stacks-repository");
    return listInstalledStacksFromDb();
  })();
  const installed = stacks.filter(
    (stack) => stack.status === "installed" || stack.status === "error");
  const previous = await readManifest(stacksRoot);
  const imageRefs: HaAppImageRef[] = [];
  const volumeRefs: HaAppVolumeRef[] = [];
  for (const stack of installed) {
    const composePath = resolveInstalledComposePath({
      appId: stack.appId, composePath: stack.composePath, stackName: stack.stackName,
    });
    const composeContent = await readFile(composePath, "utf8").catch(() =>
      conflict("app-compose-unreadable", `app=${stack.appId}`));
    const dotEnv = await readFile(path.join(path.dirname(composePath), ".env"), "utf8")
      .then(parseEnvText).catch(() => ({}));
    const refs = appReplicationRefs({
      appId: stack.appId,
      stackName: stack.stackName,
      composeContent,
      env: { AppID: stack.appId, ...dotEnv, ...(stack.env ?? {}) },
    });
    imageRefs.push(...refs.images);
    volumeRefs.push(...refs.volumes);
  }

  const images: HaAppReplicationManifest["images"] = [];
  const seenImages = new Map<string, HaAppReplicationManifest["images"][number]>();
  for (const ref of imageRefs) {
    updateCopyProgress({
      stage: "preparing",
      currentLabel: `preparing ${ref.appId} app image`,
    });
    let inspected = await inspectImage(ref.image);
    if (!inspected?.Id) {
      await pullImage(ref.image);
      inspected = await inspectImage(ref.image);
    }
    if (!inspected?.Id || !/^sha256:[a-f0-9]{64}$/.test(inspected.Id)) {
      conflict("app-image-missing", `app=${ref.appId} image=${ref.image}`);
    }
    const prior = seenImages.get(inspected.Id);
    if (prior) {
      images.push({ ...prior, appId: ref.appId, service: ref.service, image: ref.image });
      continue;
    }
    const archive = `${inspected.Id.slice("sha256:".length)}.tar`;
    const known = previous?.images.find((entry) => entry.imageId === inspected!.Id);
    const hashed = await ensureArchive({
      directory: path.join(stacksRoot, HA_IMAGES_DIR),
      archive,
      known,
      produce: (temp) => dockerDownloadToFile(
        `/images/${encodeURIComponent(inspected!.Id!)}/get`, temp),
    });
    const entry = {
      appId: ref.appId,
      service: ref.service,
      image: ref.image,
      imageId: inspected.Id,
      repoDigests: (inspected.RepoDigests ?? []).filter(Boolean).slice(0, 32),
      archive,
      ...hashed,
    };
    seenImages.set(inspected.Id, entry);
    images.push(entry);
  }

  const volumes: HaAppReplicationManifest["volumes"] = [];
  const seenVolumes = new Set<string>();
  for (const ref of volumeRefs) {
    if (seenVolumes.has(ref.volume)) continue;
    seenVolumes.add(ref.volume);
    updateCopyProgress({
      stage: "preparing",
      currentLabel: `preparing ${ref.appId} app volume`,
    });
    const archive = `${createHash("sha256").update(ref.volume).digest("hex")}.tar`;
    // Volumes change whenever the app runs: always re-export while paused.
    const hashed = await ensureArchive({
      directory: path.join(stacksRoot, HA_VOLUMES_DIR),
      archive,
      produce: async (temp) => {
        const containerId = await tempContainer({
          image: ref.image, volume: ref.volume, readOnly: true,
        });
        try {
          await dockerDownloadToFile(
            `/containers/${encodeURIComponent(containerId)}/archive?path=${encodeURIComponent("/ha-volume")}`,
            temp,
          );
        } finally {
          await removeContainer(containerId);
        }
      },
    });
    volumes.push({
      appId: ref.appId, service: ref.service, volume: ref.volume, archive, ...hashed,
    });
  }

  const manifest: HaAppReplicationManifest = { version: 1, images, volumes };
  const imagesDir = path.join(stacksRoot, HA_IMAGES_DIR);
  await mkdir(imagesDir, { recursive: true, mode: 0o700 });
  const manifestTemp = path.join(imagesDir, `.manifest-${randomUUID()}.json`);
  await writeFile(manifestTemp, JSON.stringify(manifest, null, 2), { mode: 0o600 });
  await rename(manifestTemp, path.join(imagesDir, "manifest.json"));
  // Prune archives of deleted/updated apps so they stop being copied.
  const keepImages = new Set(images.map((entry) => entry.archive));
  const keepVolumes = new Set(volumes.map((entry) => entry.archive));
  for (const [directory, keep] of [
    [imagesDir, keepImages],
    [path.join(stacksRoot, HA_VOLUMES_DIR), keepVolumes],
  ] as const) {
    for (const name of await readdir(directory).catch(() => [])) {
      if (name.endsWith(".tar") && !keep.has(name)) {
        await rm(path.join(directory, name), { force: true }).catch(() => undefined);
      }
    }
  }
  return manifest;
}

function splitImageRef(ref: string): { repo: string; tag: string } | null {
  if (ref.includes("@")) return null; // digest reference: load keeps the ID
  const match = ref.match(/^(.+):([^:/]+)$/);
  return match ? { repo: match[1], tag: match[2] } : { repo: ref, tag: "latest" };
}

/**
 * Activation: hash-check + load every replicated image, verify its ID,
 * tag it to the compose reference, and recreate named volumes from
 * their archives. Caller has removed Homeio app containers first.
 */
export async function restoreHaAppReplication(input?: {
  stacksRoot?: string;
  /** Load images only (after a copy lands on the backup computer);
   * named volumes are recreated on switch, before apps start. */
  imagesOnly?: boolean;
}): Promise<HaAppReplicationManifest | null> {
  const stacksRoot = input?.stacksRoot ?? resolveStoreStacksRoot();
  const manifest = await readManifest(stacksRoot);
  if (!manifest) return null;
  const loaded = new Set<string>();
  for (const entry of manifest.images) {
    updateCopyProgress({
      stage: "checking",
      currentLabel: `loading ${entry.appId} app image`,
    });
    const file = path.join(stacksRoot, HA_IMAGES_DIR, entry.archive);
    if (!loaded.has(entry.imageId)) {
      const existing = await inspectImage(entry.imageId).catch(() => null);
      if (!existing?.Id) {
        // Only hash + load when Docker does not already have this exact
        // image: re-hashing/re-loading a multi-GB archive on every
        // 2-minute copy made applying look stuck for many minutes.
        updateCopyProgress({
          stage: "checking",
          currentLabel: `checking ${entry.appId} app image`,
        });
        const hashed = await sha256File(file, () => updateCopyProgress({
          stage: "checking",
          currentLabel: `checking ${entry.appId} app image`,
        })).catch(() =>
          conflict("app-image-archive-missing", `app=${entry.appId} image=${entry.image}`));
        if (hashed.sha256 !== entry.archiveSha256 || hashed.bytes !== entry.archiveBytes) {
          conflict("app-image-archive-mismatch", `app=${entry.appId} image=${entry.image}`);
        }
        await dockerUploadFile("/images/load?quiet=1", file, () =>
          updateCopyProgress({
            stage: "checking",
            currentLabel: `loading ${entry.appId} app image`,
          }));
      }
      const verified = await inspectImage(entry.imageId);
      if (verified?.Id !== entry.imageId) {
        conflict("app-image-verify-failed", `app=${entry.appId} image=${entry.image}`);
      }
      loaded.add(entry.imageId);
    }
    const split = splitImageRef(entry.image);
    if (split) {
      const tagged = await dockerCall(
        `/images/${encodeURIComponent(entry.imageId)}/tag?repo=${encodeURIComponent(split.repo)}&tag=${encodeURIComponent(split.tag)}`,
        { method: "POST", timeoutMs: 60_000 },
      );
      if (dockerFailed(tagged)) {
        conflict("app-image-tag-failed",
          `app=${entry.appId} image=${entry.image} docker=${tagged.statusCode}`);
      }
    }
  }
  for (const entry of input?.imagesOnly ? [] : manifest.volumes) {
    updateCopyProgress({
      stage: "checking",
      currentLabel: `restoring ${entry.appId} app volume`,
    });
    const file = path.join(stacksRoot, HA_VOLUMES_DIR, entry.archive);
    const hashed = await sha256File(file).catch(() =>
      conflict("app-volume-archive-missing", `app=${entry.appId} volume=${entry.volume}`));
    if (hashed.sha256 !== entry.archiveSha256 || hashed.bytes !== entry.archiveBytes) {
      conflict("app-volume-archive-mismatch", `app=${entry.appId} volume=${entry.volume}`);
    }
    const image = manifest.images.find((item) => item.appId === entry.appId)?.image;
    if (!image) conflict("app-volume-image-missing", `app=${entry.appId}`);
    // Recreate the volume so files deleted on the main computer are
    // really gone here, then extract the archived contents.
    await dockerCall(`/volumes/${encodeURIComponent(entry.volume)}?force=true`, {
      method: "DELETE", timeoutMs: 60_000,
    }).catch(() => undefined);
    const created = await dockerCall("/volumes/create", {
      method: "POST", timeoutMs: 60_000, body: { Name: entry.volume },
    });
    if (dockerFailed(created)) {
      conflict("app-volume-restore-failed",
        `app=${entry.appId} volume=${entry.volume} docker=${created.statusCode}`);
    }
    const containerId = await tempContainer({
      image, volume: entry.volume, readOnly: false,
    });
    try {
      // Archive was read as /ha-volume/...; extract at / so contents
      // land back inside the volume mount.
      const info = await stat(file);
      await new Promise<void>((resolve, reject) => {
        const req = request({
          ...dockerRequestOptions(),
          path: `/containers/${encodeURIComponent(containerId)}/archive?path=${encodeURIComponent("/")}`,
          method: "PUT",
          headers: {
            Host: "docker",
            "Content-Type": "application/x-tar",
            "Content-Length": info.size,
          },
        }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => chunks.push(chunk as Buffer));
          res.on("end", () => {
            if ((res.statusCode ?? 0) >= 400) {
              reject(new ClusterStateError("conflict", "app-volume-restore-failed",
                `app=${entry.appId} volume=${entry.volume} docker=${res.statusCode} ` +
                Buffer.concat(chunks).toString("utf8").slice(0, 160)));
            } else resolve();
          });
        });
        req.setTimeout(2 * 60 * 60_000, () =>
          req.destroy(new Error("Docker API request timed out")));
        req.on("error", reject);
        createReadStream(file).pipe(req);
      });
    } finally {
      await removeContainer(containerId);
    }
  }
  return manifest;
}
