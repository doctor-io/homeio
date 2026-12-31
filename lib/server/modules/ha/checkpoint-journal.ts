import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";
import { checkpointSetSchema } from "./checkpoint-set";
import { LocalRecordStore } from "./local-record";
import { ClusterStateError } from "./state";

const id = z.uuid().refine(value => value === value.toLowerCase());
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const bindingSchema = z.strictObject({ clusterId: id, targetNodeId: id });
const intentSchema = z.strictObject({
  set: checkpointSetSchema,
  sourceReceiptDigest: digest,
  layoutDigest: digest,
});
const evidenceSchema = z.strictObject({
  databaseValidationDigest: digest,
  stagingSealDigest: digest,
});
const proofSchema = evidenceSchema.extend({ digest });
const receivingSchema = intentSchema.extend({ stage: z.literal("receiving") });
const verifiedSchema = intentSchema.extend({ stage: z.literal("verified"), proof: proofSchema });
const pendingSchema = z.discriminatedUnion("stage", [receivingSchema, verifiedSchema]);
const ledgerSchema = z.strictObject({
  version: z.literal(1),
  binding: bindingSchema,
  revision: counter,
  committed: verifiedSchema.nullable(),
  previous: verifiedSchema.nullable(),
  pending: pendingSchema.nullable(),
});
type Intent = z.infer<typeof intentSchema>;
type Verified = z.infer<typeof verifiedSchema>;
type Evidence = z.infer<typeof evidenceSchema>;
type Ledger = z.infer<typeof ledgerSchema>;
export type ReplicaCheckpointBinding = z.infer<typeof bindingSchema>;

function invalid(): never { throw new ClusterStateError("invalid"); }
function conflict(reason = "checkpoint-journal-conflict"): never {
  throw new ClusterStateError("conflict", reason);
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) invalid();
  return result.data;
}
function proofDigest(intent: Intent, evidence: Evidence) {
  return createHash("sha256").update(JSON.stringify(["homeio-ha-replica-verification-v1",
    intent.set, intent.sourceReceiptDigest, intent.layoutDigest,
    evidence.databaseValidationDigest, evidence.stagingSealDigest])).digest("hex");
}

function extendsHistory(previous: Verified | null, next: Intent) {
  const scope = next.set.scope;
  if (!previous) return scope.previousCheckpointDigest === null;
  const prior = previous.set.scope;
  return scope.previousCheckpointDigest === previous.set.digest &&
    next.set.digest !== previous.set.digest && scope.checkpointId !== prior.checkpointId &&
    scope.generation >= prior.generation &&
    (scope.generation > prior.generation || scope.sourceNodeId === prior.sourceNodeId);
}

function matchesBinding(binding: ReplicaCheckpointBinding, intent: Intent) {
  return intent.set.scope.clusterId === binding.clusterId && intent.set.scope.targetNodeId === binding.targetNodeId;
}

function validateLedger(input: unknown, binding: ReplicaCheckpointBinding): Ledger {
  const ledger = parse(ledgerSchema, input);
  if (ledger.binding.clusterId !== binding.clusterId || ledger.binding.targetNodeId !== binding.targetNodeId) conflict("checkpoint-journal-binding-mismatch");
  for (const record of [ledger.previous, ledger.committed, ledger.pending]) {
    if (!record) continue;
    if (!matchesBinding(binding, record) ||
        (record.stage === "verified" && record.proof.digest !== proofDigest(record, record.proof))) invalid();
  }
  if (ledger.previous && !ledger.committed) invalid();
  if (ledger.committed && !extendsHistory(ledger.previous, ledger.committed)) invalid();
  if (ledger.pending && (!extendsHistory(ledger.committed, ledger.pending) ||
    (ledger.pending.set.scope.checkpointId === ledger.previous?.set.scope.checkpointId ||
      ledger.pending.set.digest === ledger.previous?.set.digest))) invalid();
  return ledger;
}

function sameIntent(a: Intent, b: Intent) {
  return JSON.stringify(a.set) === JSON.stringify(b.set) &&
    a.sourceReceiptDigest === b.sourceReceiptDigest && a.layoutDigest === b.layoutDigest;
}

function nextRevision(ledger: Ledger, expectedRevision: number) {
  if (ledger.revision !== expectedRevision || ledger.revision === Number.MAX_SAFE_INTEGER) conflict("checkpoint-journal-revision-mismatch");
  return ledger.revision + 1;
}

/** Durable receiver-side staging journal, kept outside all replica/backup roots.
 * Caller must independently verify current membership/marker, source signature,
 * approved plan, target mount/layout and actual data. Only a trusted coordinator
 * may record real, independently computed DB validation and staging seal evidence.
 * "Committed" means a fully verified local staged checkpoint, NOT a live restore
 * or authority to promote. Never expose these methods as generic HTTP writes.
 * No data deleted or transferred here; no idle work. A crash or missing ledger
 * requires reconciliation, not initialization or an automatic retry. */
export class ReplicaCheckpointJournal {
  private readonly binding: ReplicaCheckpointBinding;
  private readonly record: LocalRecordStore<Ledger>;

  constructor(directory: string, binding: ReplicaCheckpointBinding) {
    this.binding = parse(bindingSchema, binding);
    this.record = new LocalRecordStore(directory, "checkpoint.json", value => validateLedger(value, this.binding));
  }

  load() { return this.record.load(); }

  /** Explicit fresh enrollment only. Never repair a missing record. */
  initialize() {
    return this.record.initialize(() => ({
      version: 1, binding: this.binding, revision: 0, committed: null, previous: null, pending: null,
    }));
  }

  begin(expectedRevision: number, input: Intent) {
    const intent = parse(intentSchema, input);
    return this.record.update(ledger => {
      const revision = nextRevision(ledger, expectedRevision);
      if (ledger.pending) conflict("recipient-checkpoint-pending");
      if (!matchesBinding(this.binding, intent) || !extendsHistory(ledger.committed, intent) ||
          (intent.set.scope.checkpointId === ledger.previous?.set.scope.checkpointId ||
          intent.set.digest === ledger.previous?.set.digest)) {
        conflict("recipient-previous-checkpoint-mismatch");
      }
      return { ...ledger, revision, pending: { ...intent, stage: "receiving" } };
    });
  }

  recordVerified(expectedRevision: number, input: Intent & Evidence) {
    const parsed = parse(intentSchema.extend(evidenceSchema.shape), input);
    const intent = parse(intentSchema, { set: parsed.set, sourceReceiptDigest: parsed.sourceReceiptDigest, layoutDigest: parsed.layoutDigest });
    const evidence = parse(evidenceSchema, { databaseValidationDigest: parsed.databaseValidationDigest, stagingSealDigest: parsed.stagingSealDigest });
    return this.record.update(ledger => {
      const revision = nextRevision(ledger, expectedRevision);
      if (ledger.pending?.stage !== "receiving" || !sameIntent(ledger.pending, intent)) conflict("checkpoint-journal-verify-mismatch");
      return { ...ledger, revision, pending: {
        ...intent, stage: "verified", proof: { ...evidence, digest: proofDigest(intent, evidence) },
      } };
    });
  }

  /** Explicit recovery: discard an uncommitted pending checkpoint (failed or
   * interrupted replication). Committed/previous history is untouched and no
   * bytes are deleted here; staged data is retained for inspection or removed
   * by the separate retention policy. Never call automatically on boot. */
  discardPending(expectedRevision: number, checkpointDigest: string) {
    parse(digest, checkpointDigest);
    return this.record.update(ledger => {
      const revision = nextRevision(ledger, expectedRevision);
      if (!ledger.pending || ledger.pending.set.digest !== checkpointDigest) conflict("checkpoint-journal-discard-mismatch");
      return { ...ledger, revision, pending: null };
    });
  }

  /** Atomic local pointer switch only after matching verified evidence.
   * Old committed replica remains referenced as previous. Its bytes may not be
   * deleted until a separate, safe retention/recovery policy allows it. */
  commit(expectedRevision: number, checkpointDigest: string, verificationDigest: string) {
    parse(digest, checkpointDigest);
    parse(digest, verificationDigest);
    return this.record.update(ledger => {
      const revision = nextRevision(ledger, expectedRevision);
      if (ledger.pending?.stage !== "verified" || ledger.pending.set.digest !== checkpointDigest ||
          ledger.pending.proof.digest !== verificationDigest) conflict("checkpoint-journal-commit-mismatch");
      return { ...ledger, revision, previous: ledger.committed, committed: ledger.pending, pending: null };
    });
  }
}
