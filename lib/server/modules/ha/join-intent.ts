import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";
import { BootstrapError, claimJoinCode } from "./bootstrap-transport";
import type { HaSetupOffer } from "./pairing";
import { decodeJoinCode } from "./join-code";
import { LocalRecordStore } from "./local-record";
import { inspectPeerCertificate, type NodeIdentity } from "./node-identity";
import { parsePrivateEndpoint, type PrivateEndpoint } from "./private-endpoint";
import { ClusterStateError, parseClusterState } from "./state";
import { verifyPreflightApproval } from "./preflight";
import { parseAdmissionReceipt, verifyAdmissionReceipt, type AdmissionReceipt } from "./admission-receipt";

const id = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const intentSchema = z.strictObject({
  status: z.enum(["prepared", "claiming", "claimed", "admission-received"]),
  invitationId: id, clusterId: id, primaryNodeId: id,
  sourceGeneration: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  primaryPin: digest, primaryCertificate: z.string().max(4096),
  nodeId: id, nodePin: digest, codeDigest: digest,
  endpoint: z.unknown(), approvedPlanDigest: digest.nullable(), receipt: z.unknown().nullable(),
  autoSetup: z.boolean().optional(),
});
export type JoinIntent = Omit<z.infer<typeof intentSchema>, "endpoint" | "receipt"> & { endpoint: PrivateEndpoint; receipt: AdmissionReceipt | null };
type Intent = JoinIntent;
type Record = { version: 1; intent: Intent | null };
const recordSchema = z.strictObject({ version: z.literal(1), intent: intentSchema.nullable() });

function conflict(): never { throw new ClusterStateError("conflict"); }
function parseRecord(value: unknown): Record {
  const parsed = recordSchema.safeParse(value);
  if (!parsed.success) throw new ClusterStateError("invalid");
  const intent = parsed.data.intent;
  if (!intent) return { version: 1, intent: null };
  if (intent.primaryNodeId === intent.nodeId) conflict();
  if ((intent.status === "admission-received") !== (intent.receipt !== null) ||
      (intent.receipt !== null && intent.approvedPlanDigest === null)) conflict();
  return { version: 1, intent: { ...intent, endpoint: parsePrivateEndpoint(intent.endpoint),
    receipt: intent.receipt === null ? null : parseAdmissionReceipt(intent.receipt) } };
}

function forCode(code: unknown, local: NodeIdentity, stateInput: unknown, peerHost?: string): Intent {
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
    endpoint: peerHost ? { host: peerHost, port: decoded.endpoint.port } : decoded.endpoint,
    approvedPlanDigest: null, receipt: null,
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
  /** A lost HTTP response or duplicate click can acknowledge the exact
   * locally completed claim, without sending a second network request. */
  async alreadyClaimed(code: unknown, local: NodeIdentity, stateInput: unknown): Promise<boolean> {
    const state = parseClusterState(stateInput);
    if (state.role !== "standalone" || state.nodeId !== local.nodeId ||
        typeof code !== "string" || code.length > 8192) return false;
    const intent = await this.load();
    return intent?.status === "claimed" && intent.nodeId === local.nodeId &&
      intent.nodePin === inspectPeerCertificate(local.certificate, local.nodeId).pin &&
      intent.codeDigest === createHash("sha256").update(code, "utf8").digest("hex");
  }
  async prepare(code: unknown, local: NodeIdentity, state: unknown, peerHost?: string): Promise<void> {
    const intent = forCode(code, local, state, peerHost);
    await this.record.update(previous => {
      if (previous.intent && (previous.intent.status !== "prepared" || !sameIntent(previous.intent, intent))) conflict();
      return { version: 1, intent };
    });
  }
  async claim(code: unknown, local: NodeIdentity, state: unknown, setup?: HaSetupOffer, peerHost?: string): Promise<void> {
    const expected = forCode(code, local, state, peerHost);
    await this.record.update(previous => {
      if (!previous.intent || previous.intent.status !== "prepared" || !sameIntent(previous.intent, expected)) conflict();
      return { version: 1, intent: { ...previous.intent, status: "claiming", autoSetup: setup?.autoSetup === true } };
    });
    try {
      await claimJoinCode(code, local, setup, peerHost);
    } catch (error) {
      // Unreachable (nothing answered at the address) and rejected (the
      // answering computer said no / is not the code's computer) are
      // definite: the claim was not recorded anywhere. Discard the
      // intent so the operator can fix the IP address or paste a fresh
      // code and join again, instead of being stuck in "claiming"
      // forever. Outcome-unknown stays "claiming" for reconciliation.
      if (error instanceof BootstrapError &&
          (error.code === "unreachable" || error.code === "rejected")) {
        await this.record.update(previous => {
          if (!previous.intent || previous.intent.status !== "claiming" ||
              !sameIntent(previous.intent, expected)) return previous;
          return { version: 1, intent: null };
        }).catch(() => undefined);
      }
      throw error;
    }
    await this.record.update(previous => {
      if (!previous.intent || previous.intent.status !== "claiming" || !sameIntent(previous.intent, expected)) conflict();
      return { version: 1, intent: { ...previous.intent, status: "claimed" } };
    });
  }
  /** Local-admin consent to automated setup, granted after pairing (e.g.
   * the node joined on an older build without the consent option). Only a
   * completed claim can consent: prepared/claiming outcomes are not yet a
   * pairing the primary can finish. Idempotent; durable before the caller
   * starts the setup listener, and the listener handler re-checks this
   * flag on every message, so consent is never inferred by the primary. */
  async grantAutoSetup(): Promise<Intent> {
    const next = await this.record.update(previous => {
      const intent = previous.intent;
      if (!intent || intent.status !== "claimed") conflict();
      return { version: 1, intent: { ...intent, autoSetup: true } };
    });
    if (!next.intent) return conflict();
    return next.intent;
  }

  /** Reconcile the primary endpoint after a network/subnet change. Called
   * only from the pinned-mTLS setup handler (primary certificate already
   * authenticated, local consent already granted) with the primary's
   * current endpoint, so a stale join-time address cannot block admission
   * forever. Identity/invitation binding is unchanged. */
  async reconcilePrimaryEndpoint(
    invitationId: string, primaryNodeId: string, endpointInput: unknown,
  ): Promise<Intent> {
    const endpoint = parsePrivateEndpoint(endpointInput);
    const next = await this.record.update(previous => {
      const intent = previous.intent;
      if (!intent || intent.status !== "claimed" || intent.autoSetup !== true ||
          intent.invitationId !== invitationId ||
          intent.primaryNodeId !== primaryNodeId) conflict();
      return { version: 1, intent: { ...intent, endpoint } };
    });
    if (!next.intent) return conflict();
    return next.intent;
  }

  /** Trusted local-admin consent after reviewing an authenticated preflight
   * report. This never creates membership. Unknown claim outcomes still need
   * authenticated primary evidence before this workflow is invoked. */
  async approvePreflight(invitationId: string, evidence: unknown): Promise<void> {
    await this.record.update(previous => {
      const intent = previous.intent;
      if (!intent || intent.invitationId !== invitationId ||
          (intent.status !== "claimed" && intent.status !== "claiming")) conflict();
      const approval = verifyPreflightApproval(evidence, {
        invitationId, clusterId: intent.clusterId, primaryNodeId: intent.primaryNodeId,
        targetNodeId: intent.nodeId, generation: intent.sourceGeneration,
      });
      return { version: 1, intent: { ...intent, approvedPlanDigest: approval.planDigest } };
    });
  }

  /** Persist the exact verified receipt before writing membership. Crash
   * recovery can verify it again or request a fresh signed receipt; no local
   * state or workload is changed by storing it. */
  async saveAdmission(receipt: unknown, local: NodeIdentity, state: unknown): Promise<void> {
    await this.record.update(previous => {
      if (!previous.intent) conflict();
      const verified = verifyAdmissionReceipt(receipt, previous.intent, local, state);
      return { version: 1, intent: { ...previous.intent, status: "admission-received", receipt: verified.receipt } };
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
