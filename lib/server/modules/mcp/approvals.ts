import "server-only";

import { randomBytes } from "node:crypto";
import { recordMcpActivity } from "@/lib/server/modules/mcp/keys";
import { emitMcpApprovals } from "@/lib/server/modules/notifications/emitter";
import type { McpApproval } from "@/lib/shared/contracts/mcp";

// What an assistant with a "Read and act" key asked for, waiting for the
// owner's Allow or Deny on the desktop. Kept in memory: a request lives two
// minutes, so a restart losing the waiting ones only means asking again.

export const APPROVAL_TTL_MS = 2 * 60_000;
/** Settled answers stay readable through action_status for a while. */
const OUTCOME_TTL_MS = 10 * 60_000;

export type ApprovalOutcome =
  | { status: "allowed"; result: string }
  | { status: "failed"; result: string }
  | { status: "denied" }
  | { status: "expired" };

type Entry = {
  approval: McpApproval;
  /** What the activity log shows after the tool name, before the answer. */
  detail: string | null;
  perform: () => Promise<string>;
  outcome: ApprovalOutcome | null;
  /** Allowed and being done: off the pending list, not answered yet. */
  running: boolean;
  waiters: Set<(outcome: ApprovalOutcome) => void>;
  timer: ReturnType<typeof setTimeout>;
};

const entries = new Map<string, Entry>();

export function listPendingApprovals(): McpApproval[] {
  return [...entries.values()].filter((entry) => !entry.outcome && !entry.running).map((entry) => entry.approval);
}

const ANSWER: Record<ApprovalOutcome["status"], string> = {
  allowed: "you allowed",
  failed: "you allowed, it failed",
  denied: "you denied",
  expired: "nobody answered",
};

function settle(entry: Entry, outcome: ApprovalOutcome) {
  if (entry.outcome) return;
  entry.outcome = outcome;
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => entries.delete(entry.approval.id), OUTCOME_TTL_MS);
  entry.timer.unref?.();
  for (const waiter of entry.waiters) waiter(outcome);
  entry.waiters.clear();
  const detail = [entry.detail, ANSWER[outcome.status]].filter(Boolean).join(" · ");
  void recordMcpActivity(entry.approval.keyId, entry.approval.tool, detail).catch(() => undefined);
  emitMcpApprovals(listPendingApprovals());
}

export function requestApproval(input: {
  approval: Omit<McpApproval, "id" | "requestedAt" | "expiresAt">;
  detail: string | null;
  perform: () => Promise<string>;
}): string {
  const id = randomBytes(6).toString("base64url");
  const now = Date.now();
  const entry: Entry = {
    approval: {
      ...input.approval,
      id,
      requestedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + APPROVAL_TTL_MS).toISOString(),
    },
    detail: input.detail,
    perform: input.perform,
    outcome: null,
    running: false,
    waiters: new Set(),
    timer: setTimeout(() => settle(entry, { status: "expired" }), APPROVAL_TTL_MS),
  };
  entry.timer.unref?.();
  entries.set(id, entry);
  emitMcpApprovals(listPendingApprovals());
  return id;
}

/** The answer, or null when there is none yet after `waitMs`. */
export function waitForOutcome(id: string, waitMs: number): Promise<ApprovalOutcome | null> {
  const entry = entries.get(id);
  if (!entry) return Promise.resolve({ status: "expired" });
  if (entry.outcome) return Promise.resolve(entry.outcome);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      entry.waiters.delete(done);
      resolve(null);
    }, waitMs);
    const done = (outcome: ApprovalOutcome) => {
      clearTimeout(timer);
      resolve(outcome);
    };
    entry.waiters.add(done);
  });
}

/** The owner's answer. Allow runs the action here, so it happens even if the assistant stopped waiting. */
export async function decideApproval(id: string, allow: boolean): Promise<ApprovalOutcome | null> {
  const entry = entries.get(id);
  if (!entry || entry.outcome || entry.running) return null;
  if (!allow) {
    settle(entry, { status: "denied" });
    return entry.outcome;
  }
  // Taken off the pending list at once, so a double click can't run it twice.
  entry.running = true;
  clearTimeout(entry.timer);
  emitMcpApprovals(listPendingApprovals());
  try {
    settle(entry, { status: "allowed", result: await entry.perform() });
  } catch (error) {
    settle(entry, { status: "failed", result: error instanceof Error ? error.message : "unknown error" });
  }
  return entry.outcome;
}

/** For tests. */
export function clearApprovals() {
  for (const entry of entries.values()) clearTimeout(entry.timer);
  entries.clear();
}
