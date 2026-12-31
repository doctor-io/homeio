import "server-only";

import { z } from "zod";
import { LocalRecordStore } from "./local-record";
import { ClusterStateError } from "./state";

/** A small host-local audit ring. Only operation-level milestones belong here;
 * never write per-file, per-packet or routine heartbeat events. */
export const HA_AUDIT_CAPACITY = 128;
const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const eventSchema = z.strictObject({
  code: z.enum([
    "pairing", "preflight", "admission", "membership", "connection",
    "replication", "capacity", "isolation", "handoff", "activation",
    "ingress", "recovery",
  ]),
  result: z.enum(["started", "succeeded", "blocked", "failed", "cancelled"]),
  reason: z.enum([
    "identity", "generation", "incompatible", "capacity", "unreachable",
    "timeout", "integrity", "interrupted", "ownership", "unsupported",
    "io", "busy", "stale", "cancelled", "plan-mismatch", "checkpoint-pending", "app-not-stopped",
    "app-state-unknown", "dataset-mismatch", "peer-rejected",
    "switch-grant-mismatch", "config-missing", "tunnel",
  ]).optional(),
  peerId: z.uuid().optional(),
  operationId: z.uuid().optional(),
  generation: counter.positive().optional(),
  bytes: counter.optional(),
  durationMs: counter.optional(),
});
const entrySchema = eventSchema.extend({
  sequence: counter.positive(),
  timestampMs: counter,
});
const ledgerSchema = z.strictObject({
  version: z.literal(1),
  nodeId: z.uuid(),
  nextSequence: counter.positive(),
  events: z.array(entrySchema).max(HA_AUDIT_CAPACITY),
}).refine(ledger => {
  const first = ledger.nextSequence - ledger.events.length;
  return first >= 1 &&
    ledger.events.length === Math.min(HA_AUDIT_CAPACITY, ledger.nextSequence - 1) &&
    ledger.events.every((entry, index) => entry.sequence === first + index);
});
export type HaAuditEvent = z.infer<typeof eventSchema>;
type Ledger = z.infer<typeof ledgerSchema>;

function validate<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ClusterStateError("invalid");
  return result.data;
}

export class HaAuditStore {
  private readonly record: LocalRecordStore<Ledger>;

  /** Own private directory, excluded from replicated/restored data. Bind to the
   * independently verified local identity. Never initialize during recovery. */
  constructor(directory: string, private readonly nodeId: string) {
    validate(z.uuid(), nodeId);
    this.record = new LocalRecordStore(directory, "ha-events.json", value => {
      const ledger = validate(ledgerSchema, value);
      if (ledger.nodeId !== this.nodeId) throw new ClusterStateError("conflict");
      return ledger;
    });
  }

  async initialize() {
    await this.record.initialize(() => ({
      version: 1, nodeId: this.nodeId, nextSequence: 1, events: [],
    }));
  }

  /** Await durable success before a critical operation's next transition.
   * Strict schemas reject arbitrary strings, paths, error objects and secrets. */
  async append(input: HaAuditEvent) {
    const event = validate(eventSchema, input);
    const ledger = await this.record.update(previous => {
      if (previous.nextSequence === Number.MAX_SAFE_INTEGER) throw new ClusterStateError("invalid");
      return {
        ...previous, nextSequence: previous.nextSequence + 1,
        events: [...previous.events, {
          ...event, sequence: previous.nextSequence, timestampMs: Date.now(),
        }].slice(-HA_AUDIT_CAPACITY),
      };
    });
    return ledger.events[ledger.events.length - 1];
  }

  /** A cursor beyond the current ledger is invalid, not an empty success
   * (it may indicate a rollback). Report gaps after rotation explicitly. */
  async tail(after = 0, limit = 50) {
    return this.readTail(after, limit, () => this.record.load());
  }

  /** Display-only snapshot tail for the Logs view: never fails "busy"
   * behind a concurrent append or another reader (atomic-rename record). */
  async tailSnapshot(after = 0, limit = 50) {
    return this.readTail(after, limit, () => this.record.loadSnapshot());
  }

  private async readTail(after: number, limit: number, load: () => Promise<Ledger>) {
    validate(counter, after);
    validate(counter.positive().max(HA_AUDIT_CAPACITY), limit);
    const { events, nextSequence } = await load();
    const latest = nextSequence - 1;
    if (after > latest) throw new ClusterStateError("conflict");
    const earliest = nextSequence - events.length;
    return {
      earliest, latest, lost: Math.max(0, earliest - after - 1),
      events: events.filter(event => event.sequence > after).slice(0, limit),
    };
  }
}

/** Map an exact internal sub-reason (ClusterStateError.reason) to the
 * audit ring's bounded reason vocabulary, so the Logs view shows the
 * real cause instead of a coarse "interrupted" for every failure. */
export function auditReasonFor(reason: string | undefined): HaAuditEvent["reason"] {
  switch (reason) {
    case "plan-digest-mismatch": return "plan-mismatch";
    case "peer-checkpoint-pending":
    case "recipient-checkpoint-pending":
    case "recipient-previous-checkpoint-mismatch":
    case "recipient-same-checkpoint": return "checkpoint-pending";
    case "app-not-stopped": return "app-not-stopped";
    case "app-state-unknown":
    case "app-operation-failed":
    case "app-operation-timeout":
    case "app-operation-missing": return "app-state-unknown";
    case "dataset-offers-mismatch":
    case "dataset-summary-mismatch":
    case "checkpoint-set-digest-mismatch":
    case "checkpoint-receipt-mismatch":
    case "source-root-missing":
    case "staging-root-missing": return "dataset-mismatch";
    case "peer-rejected":
    case "control-peer-mismatch":
    case "control-peer-untrusted":
    case "peer-not-member":
    case "peer-checkpoint-status-invalid": return "peer-rejected";
    case "switch-grant-mismatch": return "switch-grant-mismatch";
    case "config-missing":
    case "local-endpoint-missing":
    case "external-dependency-config-missing": return "config-missing";
    case "tunnel-other-connectors":
    case "tunnel-state-unknown":
    case "tunnel-stop-failed": return "tunnel";
    case "receive-capacity": return "capacity";
    case "inventory-helper-missing":
    case "inventory-blocked": return "unsupported";
    case "not-primary": return "ownership";
    case "operation-in-progress": return "busy";
    case "unreachable": return "unreachable";
    case "outcome-unknown": return "timeout";
    default: return "interrupted";
  }
}
