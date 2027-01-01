import "server-only";

import { createHash, sign, verify, X509Certificate } from "node:crypto";
import { z } from "zod";
import { parseHaConfig, type HaConfig } from "./config";
import { inspectPeerCertificate, type NodeIdentity } from "./node-identity";
import { assessPreflight, parseSourcePreflight, parseTargetPreflight, verifyPreflightApproval, type SourcePreflight, type TargetPreflight } from "./preflight";
import { ClusterStateError } from "./state";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const scopeSchema = z.strictObject({
  invitationId: z.uuid(), clusterId: z.uuid(), primaryNodeId: z.uuid(), targetNodeId: z.uuid(),
  generation: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
export type AdmissionScope = z.infer<typeof scopeSchema>;
const payloadSchema = z.strictObject({
  version: z.literal(1), scope: scopeSchema, kind: z.enum(["source", "target"]),
  nodeId: z.uuid(), configDigest: digest, measuredAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  measurement: z.unknown(),
});
const envelopeSchema = z.strictObject({
  payload: payloadSchema, signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
type Payload = z.infer<typeof payloadSchema>;

function conflict(): never { throw new ClusterStateError("conflict"); }
function hash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function scopeFor(scope: AdmissionScope) {
  return scopeSchema.parse(scope);
}
function checkedPayload(value: unknown) {
  const payload = payloadSchema.parse(value);
  const scope = payload.scope;
  if (scope.primaryNodeId === scope.targetNodeId ||
      payload.nodeId !== (payload.kind === "source" ? scope.primaryNodeId : scope.targetNodeId)) conflict();
  const measurement = payload.kind === "source"
    ? parseSourcePreflight(payload.measurement) : parseTargetPreflight(payload.measurement);
  if (payload.kind === "source") {
    const source = measurement as SourcePreflight;
    if (source.clusterId !== scope.clusterId || source.primaryNodeId !== payload.nodeId) conflict();
  } else if ((measurement as TargetPreflight).nodeId !== payload.nodeId) conflict();
  return { ...payload, measurement };
}
function signedBytes(payload: Payload) {
  return Buffer.from(JSON.stringify(["homeio/ha/preflight-measurement/v1", payload]), "utf8");
}

/** Bind local paths, peer, dataset inventory and resource policy without
 * transmitting paths in the envelope. Approval fills plan/layout digests
 * afterwards; neither is trusted as an input to local measurement. */
export function preflightConfigDigest(configInput: HaConfig) {
  const config = parseHaConfig(configInput);
  const { planDigest: _plan, layoutDigest: _layout, sourceRoots, stagingRoots, datasets, ...other } = config;
  return hash(["homeio/ha/preflight-config/v1", other,
    Object.entries(sourceRoots).sort(([a], [b]) => a.localeCompare(b)),
    Object.entries(stagingRoots).sort(([a], [b]) => a.localeCompare(b)),
    [...datasets].sort((a, b) => a.datasetId.localeCompare(b.datasetId))]);
}

/** Internal collector only. The measurement must be acquired locally from
 * real native probes, never forwarded from an HTTP caller. */
export function signPreflightMeasurement(input: {
  identity: NodeIdentity; scope: AdmissionScope; config: HaConfig;
  kind: "source" | "target"; measurement: SourcePreflight | TargetPreflight; measuredAt: number;
}) {
  const payload = checkedPayload({
    version: 1, scope: scopeFor(input.scope), kind: input.kind, nodeId: input.identity.nodeId,
    configDigest: preflightConfigDigest(input.config), measuredAt: input.measuredAt,
    measurement: input.measurement,
  });
  return { payload, signature: sign(null, signedBytes(payload), input.identity.privateKey).toString("base64url") };
}

function verifyMeasurement(input: unknown, expected: {
  scope: AdmissionScope; kind: "source" | "target"; certificate: string; pin: string;
}) {
  const envelope = envelopeSchema.parse(input);
  const payload = checkedPayload(envelope.payload);
  if (JSON.stringify(payload.scope) !== JSON.stringify(scopeFor(expected.scope)) || payload.kind !== expected.kind ||
      payload.measuredAt > Date.now() + 30_000 || payload.measuredAt < Date.now() - 5 * 60_000) conflict();
  const peer = inspectPeerCertificate(expected.certificate, payload.nodeId);
  const signature = Buffer.from(envelope.signature, "base64url");
  if (peer.pin !== expected.pin || signature.length !== 64 || signature.toString("base64url") !== envelope.signature ||
      !verify(null, signedBytes(payload), new X509Certificate(peer.certificate).publicKey, signature)) conflict();
  return payload;
}

/** Construct admin consent server-side from the two pinned, scoped signed
 * measurements. Neither a fabricated UI timestamp nor a swapped local
 * dataset mapping can authorize admission. */
export function inspectSignedAdmissionEvidence(options: {
  scope: AdmissionScope; source: unknown; target: unknown;
  primary: { certificate: string; pin: string }; standby: { certificate: string; pin: string };
  localNodeId: string; localConfig: HaConfig;
}) {
  const source = verifyMeasurement(options.source, { scope: options.scope, kind: "source", ...options.primary });
  const target = verifyMeasurement(options.target, { scope: options.scope, kind: "target", ...options.standby });
  const local = options.localNodeId === source.nodeId ? source : options.localNodeId === target.nodeId ? target : conflict();
  const peer = local.kind === "source" ? target.nodeId : source.nodeId;
  if (options.localConfig.peerNodeId !== peer || local.configDigest !== preflightConfigDigest(options.localConfig)) conflict();
  const sourceMeasurement = source.measurement as SourcePreflight;
  const targetMeasurement = target.measurement as TargetPreflight;
  const report = assessPreflight(sourceMeasurement, targetMeasurement);
  const evidence = {
    source: sourceMeasurement, target: targetMeasurement, invitationId: options.scope.invitationId,
    generation: options.scope.generation, sourceMeasuredAt: source.measuredAt,
    targetMeasuredAt: target.measuredAt, approvedAt: Date.now(), approvedPlanDigest: report.planDigest,
  };
  return { evidence, report, config: { ...options.localConfig, planDigest: report.planDigest,
    layoutDigest: local.configDigest } };
}

/** Admission remains a separate explicit consent step; a blocked report
 * can be displayed by the read-only exchange but never authorizes trust. */
export function buildSignedAdmissionEvidence(options: Parameters<typeof inspectSignedAdmissionEvidence>[0]) {
  const result = inspectSignedAdmissionEvidence(options);
  verifyPreflightApproval(result.evidence, options.scope);
  return result;
}
