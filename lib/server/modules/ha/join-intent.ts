import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";
import { claimJoinCode } from "./bootstrap-transport";
import { decodeJoinCode } from "./join-code";
import { LocalRecordStore } from "./local-record";
import { inspectPeerCertificate, type NodeIdentity } from "./node-identity";
import { parsePrivateEndpoint, type PrivateEndpoint } from "./private-endpoint";
import { ClusterStateError, parseClusterState } from "./state";

const id = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const intentSchema = z.strictObject({
  status: z.enum(["prepared", "claiming", "claimed"]),
  invitationId: id, clusterId: id, primaryNodeId: id,
  sourceGeneration: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  primaryPin: digest, primaryCertificate: z.string().max(4096),
  nodeId: id, nodePin: digest, codeDigest: digest,
  endpoint: z.unknown(),
});
type Intent = Omit<z.infer<typeof intentSchema>, "endpoint"> & { endpoint: PrivateEndpoint };
type Record = { version: 1; intent: Intent | null };
const recordSchema = z.strictObject({ version: z.literal(1), intent: intentSchema.nullable() });

function conflict(): never { throw new ClusterStateError("conflict"); }
function parseRecord(value: unknown): Record {
  const parsed = recordSchema.safeParse(value);
  if (!parsed.success) throw new ClusterStateError("invalid");
  const intent = parsed.data.intent;
  if (!intent) return { version: 1, intent: null };
  if (intent.primaryNodeId === intent.nodeId) conflict();
  return { version: 1, intent: { ...intent, endpoint: parsePrivateEndpoint(intent.endpoint) } };
}

function forCode(code: unknown, local: NodeIdentity, stateInput: unknown): Intent {
  const state = parseClusterState(stateInput);
  if (state.role !== "standalone" || state.nodeId !== local.nodeId) conflict();
  const decoded = decodeJoinCode(code);
  const { scope } = decoded.invitation;
  if (scope.primaryNodeId === local.nodeId) conflict();
  return {
    status: "prepared",
    invitationId: decoded.invitation.id, clusterId: scope.clusterId, primaryNodeId: scope.primaryNodeId,
    sourceGeneration: scope.generation, primaryPin: scope.primaryCertificatePin,
    primaryCertificate: decoded.certificate, nodeId: local.nodeId,
    nodePin: inspectPeerCertificate(local.certificate, local.nodeId).pin,
    codeDigest: createHash("sha256").update(code as string, "utf8").digest("hex"),
    endpoint: decoded.endpoint,
  };
}

function sameIntent(before: Intent, after: Intent): boolean {
  return before.invitationId === after.invitationId && before.clusterId === after.clusterId &&
    before.primaryNodeId === after.primaryNodeId && before.primaryPin === after.primaryPin &&
    before.sourceGeneration === after.sourceGeneration && before.nodeId === after.nodeId &&
    before.nodePin === after.nodePin && before.codeDigest === after.codeDigest &&
    before.primaryCertificate === after.primaryCertificate &&
    before.endpoint.host === after.endpoint.host && before.endpoint.port === after.endpoint.port;
}

/** On the joining host, persist intent before any network claim. Only the
 * hash of the high-entropy join code is retained. A crash/timeout after
 * sending leaves "claiming", never automatically reissues or retries.
 * Reconciliation requires an authenticated primary decision (future gate). */
export class JoinIntentStore {
  private readonly record: LocalRecordStore<Record>;
  constructor(directory: string) {
    this.record = new LocalRecordStore(directory, "join-intent.json", parseRecord);
  }
  async initialize(): Promise<void> {
    await this.record.initialize(() => ({ version: 1, intent: null }));
  }
  async load(): Promise<Intent | null> {
    return (await this.record.load()).intent;
  }
  async prepare(code: unknown, local: NodeIdentity, state: unknown): Promise<void> {
    const intent = forCode(code, local, state);
    await this.record.update(previous => {
      if (previous.intent && (previous.intent.status !== "prepared" || !sameIntent(previous.intent, intent))) conflict();
      return { version: 1, intent };
    });
  }
  async claim(code: unknown, local: NodeIdentity, state: unknown): Promise<void> {
    const expected = forCode(code, local, state);
    await this.record.update(previous => {
      if (!previous.intent || previous.intent.status !== "prepared" || !sameIntent(previous.intent, expected)) conflict();
      return { version: 1, intent: { ...previous.intent, status: "claiming" } };
    });
    await claimJoinCode(code, local);
    await this.record.update(previous => {
      if (!previous.intent || previous.intent.status !== "claiming" || !sameIntent(previous.intent, expected)) conflict();
      return { version: 1, intent: { ...previous.intent, status: "claimed" } };
    });
  }
  /** Only unsent intents can be discarded locally. An uncertain/claimed
   * intent needs explicit primary-side reconciliation, not local reset. */
  async cancelUnsent(invitationId: string): Promise<void> {
    await this.record.update(previous => {
      if (previous.intent?.status !== "prepared" || previous.intent.invitationId !== invitationId) conflict();
      return { version: 1, intent: null };
    });
  }
}
