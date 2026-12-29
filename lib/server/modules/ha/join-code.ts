import "server-only";

import { z } from "zod";
import { inspectPeerCertificate } from "./node-identity";
import { parsePairingInvitation, type PairingInvitation } from "./pairing";
import { parsePrivateEndpoint, type PrivateEndpoint } from "./private-endpoint";
import { ClusterStateError } from "./state";

const PREFIX = "homeio-ha-v1.";
const MAX_CODE_LENGTH = 8192;
const codeSchema = z.strictObject({
  invitation: z.unknown(),
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  certificate: z.string().max(4096),
  endpoint: z.unknown(),
});
export type JoinCode = {
  invitation: PairingInvitation;
  token: string;
  certificate: string;
  endpoint: PrivateEndpoint;
};

function invalid(): never { throw new ClusterStateError("invalid"); }

function validate(input: unknown): JoinCode {
  const result = codeSchema.safeParse(input);
  if (!result.success) return invalid();
  const { token, certificate } = result.data;
  const invitation = parsePairingInvitation(result.data.invitation);
  const endpoint = parsePrivateEndpoint(result.data.endpoint);
  const bytes = Buffer.from(token, "base64url");
  if (bytes.length !== 32 || bytes.toString("base64url") !== token) invalid();
  const identity = inspectPeerCertificate(certificate, invitation.scope.primaryNodeId);
  if (identity.pin !== invitation.scope.primaryCertificatePin ||
      Date.now() < invitation.issuedAt || Date.now() >= invitation.expiresAt) invalid();
  return { invitation, token, certificate, endpoint };
}

/** Copy/paste secret, never a URL or log field. Includes the primary's public
 * leaf certificate, invitation and literal private path for pinned bootstrap. */
export function encodeJoinCode(input: JoinCode): string {
  const code = PREFIX + Buffer.from(JSON.stringify(validate(input)), "utf8").toString("base64url");
  if (code.length > MAX_CODE_LENGTH) invalid();
  return code;
}

export function decodeJoinCode(code: unknown): JoinCode {
  if (typeof code !== "string" || code.length > MAX_CODE_LENGTH || !code.startsWith(PREFIX)) return invalid();
  const value = code.slice(PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/.test(value)) invalid();
  const data = Buffer.from(value, "base64url");
  if (data.toString("base64url") !== value) invalid();
  try { return validate(JSON.parse(data.toString("utf8"))); }
  catch { return invalid(); }
}
