import "server-only";

import { z } from "zod";
import { parsePasskeyOrigin } from "@/lib/shared/contracts/passkeys";
import type { StoredPasskey } from "@/lib/server/db/schema";

const base64url = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+$/);
const storedKey = z.object({
  id: base64url(2048), publicKey: base64url(8192),
  label: z.string().trim().min(1).max(80),
  origin: z.string().refine(origin => parsePasskeyOrigin(origin) !== null),
  counter: z.number().int().min(0).max(0xffffffff),
  userHandle: base64url(86), createdAt: z.iso.datetime(),
  deviceType: z.enum(["singleDevice", "multiDevice"]), backedUp: z.boolean(),
}).strict();

/** Only structurally valid public credentials are carried through imports. */
export function sanitizePasskeys(value: unknown): StoredPasskey[] {
  if (!Array.isArray(value) || value.length > 10) return [];
  const result: StoredPasskey[] = [];
  const ids = new Set<string>();
  for (const input of value) {
    const parsed = storedKey.safeParse(input);
    if (!parsed.success || ids.has(parsed.data.id)) continue;
    ids.add(parsed.data.id);
    result.push(parsed.data);
  }
  return result;
}

export const registrationResponseSchema = z.object({
  id: base64url(2048), rawId: base64url(2048), type: z.literal("public-key"),
  response: z.object({ clientDataJSON: base64url(16384), attestationObject: base64url(48000) }).passthrough(),
  clientExtensionResults: z.object({}).passthrough(),
}).passthrough();

export const authenticationResponseSchema = z.object({
  id: base64url(2048), rawId: base64url(2048), type: z.literal("public-key"),
  response: z.object({
    clientDataJSON: base64url(16384), authenticatorData: base64url(4096),
    signature: base64url(8192), userHandle: base64url(86).optional(),
  }).passthrough(),
  clientExtensionResults: z.object({}).passthrough(),
}).passthrough();

/** Bound actual bytes, not just Content-Length; a chunked body has no length. */
export async function readAuthJson(request: Request): Promise<unknown> {
  const limit = 64 * 1024;
  if (Number(request.headers.get("content-length")) > limit || !request.body) throw new Error("Invalid authentication payload");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        throw new Error("Invalid authentication payload");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
}

export function isPasskeyJsonRequest(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  return request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() === "application/json"
    && (!site || site === "same-origin");
}
