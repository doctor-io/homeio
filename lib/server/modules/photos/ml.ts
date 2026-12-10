import "server-only";

import os from "node:os";
import { dockerCall, dockerFailed } from "@/lib/server/modules/docker/engine";
import { HOMEIO_COMPONENT_LABEL } from "@/lib/server/modules/integrations/cloudflared-connectors";
import { isContainerRuntime } from "@/lib/server/modules/system/update-service";

/**
 * The photo model: Immich's machine-learning service (AGPL-3.0, like Homeio),
 * run as a Homeio component container when Faces and search is turned on. It
 * finds faces and turns photos and words into CLIP vectors; nothing it sees
 * leaves the server. Models download into a volume on first use.
 *
 * Normal install: published on 127.0.0.1 only. Docker install: joined to
 * Homeio's own network and reached by name.
 */

// ponytail: pinned; bump with the API check in ml.test.ts when Immich changes /predict.
export const ML_IMAGE = "ghcr.io/immich-app/immich-machine-learning:v3.3.6";
const NAME = "homeio-photos-ml";
const COMPONENT = "photos-ml";
const HOST_PORT = 39003;
export const CLIP_MODEL = "ViT-B-32__openai";
export const FACE_MODEL = "buffalo_l";

let baseUrl: string | null = null;

async function ownNetwork(): Promise<string | null> {
  const self = await dockerCall(`/containers/${encodeURIComponent(os.hostname())}/json`, { timeoutMs: 10_000 });
  if (dockerFailed(self)) return null;
  const networks = Object.keys((JSON.parse(self.body) as { NetworkSettings?: { Networks?: Record<string, unknown> } }).NetworkSettings?.Networks ?? {});
  return networks.find((n) => n !== "host" && n !== "none") ?? null;
}

export async function mlUrl() {
  if (baseUrl) return baseUrl;
  baseUrl = isContainerRuntime() ? `http://${NAME}:3003` : `http://127.0.0.1:${HOST_PORT}`;
  return baseUrl;
}

export async function mlState(): Promise<"absent" | "starting" | "ready" | "stopped"> {
  const inspected = await dockerCall(`/containers/${NAME}/json`, { timeoutMs: 10_000 }).catch(() => null);
  if (!inspected || inspected.statusCode === 404) return "absent";
  const running = (JSON.parse(inspected.body) as { State?: { Running?: boolean } }).State?.Running;
  if (!running) return "stopped";
  const ping = await fetch(new URL("ping", await mlUrl()), { signal: AbortSignal.timeout(3000) }).catch(() => null);
  return ping?.ok ? "ready" : "starting";
}

/** Pull the image (once, about 1 GB) and start the container; does nothing when it already runs. */
export async function startMl() {
  const state = await mlState();
  if (state === "ready" || state === "starting") return;
  if (state === "stopped") {
    await dockerCall(`/containers/${NAME}/start`, { method: "POST", timeoutMs: 60_000 });
    return;
  }
  const pulled = await dockerCall(`/images/create?fromImage=${encodeURIComponent(ML_IMAGE)}`, { method: "POST", timeoutMs: 1_800_000 });
  if (dockerFailed(pulled)) throw new Error(`Downloading the photo model failed (${pulled.statusCode})`);
  const network = isContainerRuntime() ? await ownNetwork() : null;
  const created = await dockerCall(`/containers/create?name=${NAME}`, {
    method: "POST",
    body: {
      Image: ML_IMAGE,
      Labels: { [HOMEIO_COMPONENT_LABEL]: COMPONENT },
      Env: ["MACHINE_LEARNING_MODEL_TTL=600", "MACHINE_LEARNING_WORKERS=1"],
      ExposedPorts: { "3003/tcp": {} },
      HostConfig: {
        RestartPolicy: { Name: "unless-stopped" },
        Binds: ["homeio-photos-ml-cache:/cache"],
        ...(network ? {} : { PortBindings: { "3003/tcp": [{ HostIp: "127.0.0.1", HostPort: String(HOST_PORT) }] } }),
      },
      ...(network ? { NetworkingConfig: { EndpointsConfig: { [network]: { Aliases: [NAME] } } } } : {}),
    },
    timeoutMs: 60_000,
  });
  if (dockerFailed(created)) throw new Error(`Creating the photo model container failed (${created.statusCode})`);
  const started = await dockerCall(`/containers/${NAME}/start`, { method: "POST", timeoutMs: 60_000 });
  if (dockerFailed(started)) throw new Error(`Starting the photo model failed (${started.statusCode})`);
}

/** Turning the feature off removes the container; the downloaded models stay in their volume. */
export async function stopMl() {
  await dockerCall(`/containers/${NAME}?force=true`, { method: "DELETE", timeoutMs: 30_000 });
}

export type DetectedFace = { boundingBox: { x1: number; y1: number; x2: number; y2: number }; embedding: number[]; score: number };

const vector = (value: unknown): number[] => (typeof value === "string" ? (JSON.parse(value) as number[]) : (value as number[]));

/** One photo in, its CLIP vector and faces out (box in the pixels of the image sent). */
export async function analyzeImage(image: Buffer) {
  const form = new FormData();
  form.append(
    "entries",
    JSON.stringify({
      clip: { visual: { modelName: CLIP_MODEL } },
      "facial-recognition": { detection: { modelName: FACE_MODEL, options: { minScore: 0.7 } }, recognition: { modelName: FACE_MODEL } },
    }),
  );
  form.append("image", new Blob([new Uint8Array(image)]));
  const response = await fetch(new URL("predict", await mlUrl()), { method: "POST", body: form, signal: AbortSignal.timeout(300_000) });
  if (!response.ok) throw new Error(`The photo model answered ${response.status}`);
  const body = (await response.json()) as { clip?: unknown; "facial-recognition"?: { boundingBox: DetectedFace["boundingBox"]; embedding: unknown; score: number }[]; imageWidth: number; imageHeight: number };
  return {
    clip: vector(body.clip),
    faces: (body["facial-recognition"] ?? []).map((f) => ({ ...f, embedding: vector(f.embedding) })),
    width: body.imageWidth,
    height: body.imageHeight,
  };
}

/** Words in, the CLIP vector to compare photos with. */
export async function encodeText(text: string) {
  const form = new FormData();
  form.append("entries", JSON.stringify({ clip: { textual: { modelName: CLIP_MODEL, options: { language: "en" } } } }));
  form.append("text", text);
  const response = await fetch(new URL("predict", await mlUrl()), { method: "POST", body: form, signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`The photo model answered ${response.status}`);
  return vector(((await response.json()) as { clip: unknown }).clip);
}
