"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useElevation } from "@/modules/auth/elevation/elevation-provider";
import {
  ELEVATION_REQUIRED_CODE,
  ElevationRequiredError,
  isElevationCancelled,
} from "@/modules/auth/elevation/elevation-error";
import type {
  HaAuditLog,
  HaAuditLogEntry,
  HaEnrollmentStatus,
  HaStatus,
} from "@/lib/shared/contracts/ha";
import { queryKeys } from "@/lib/shared/query-keys";
import { cn } from "@/lib/utils";
import {
  Chip,
  FIELD,
  Hero,
  Notice,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  type Tone,
} from "@/modules/settings/components/settings-parts";
import { apiJson } from "@/modules/settings/components/sections/settings-api";

/**
 * Settings → High availability. A guided four-step flow over the manual
 * active/passive cluster: create or join, precheck and approve admission,
 * configure endpoints, then sync / fail over. Raw evidence, receipts and the
 * plan digest live behind Advanced disclosures; nothing is hidden from the
 * operator, it is just not the first thing they have to read.
 */

const REASON_TEXT: Record<string, string> = {
  standalone: "Single-node installation. High availability is off.",
  "primary-verified": "This node is the verified active writer.",
  standby: "Standby node. Protected apps and shared jobs stay stopped here.",
  quarantined:
    "Quarantined after handoff. Reverse replication must complete before this node can serve again.",
  "ownership-required":
    "Ownership could not be verified against a peer, so shared writers stay blocked. Check the other node is reachable, then refresh.",
  "operation-in-progress":
    "A handoff operation is in progress or was interrupted. Shared writers stay blocked until it completes or is recovered — do not delete any HA state.",
  "enrollment-mismatch":
    "Cluster state and the enrollment marker disagree. Shared writers stay blocked; do not delete either record.",
  "missing-or-invalid":
    "HA state is missing or unreadable. Shared writers stay blocked. Check HOMEIO_HA_STATE_DIR points at this node's private HA directory.",
  "not-configured":
    "HA is enabled but HOMEIO_HA_STATE_DIR is not set to a private node-local directory. Set it and restart Homeio.",
};

/** Durable enrollment progress, in plain language. Display only, no secrets. */
const ENROLLMENT_TEXT: Record<Exclude<HaEnrollmentStatus["status"], "none">, string> = {
  unavailable: "Unavailable — refresh before retrying",
  issued: "Waiting for join code claim",
  pending: "Peer paired — admission required",
  prepared: "Join prepared",
  claiming: "Claim outcome unknown — check active node",
  claimed: "Paired — awaiting admission",
  "admission-received": "Admission receipt recorded",
};

const CONFIG_QUERY_KEY = ["settings", "ha", "config"] as const;

const BTN_PRIMARY = cn(
  PRIMARY_BUTTON,
  "inline-flex items-center justify-center gap-2 transition-[filter,transform,opacity] duration-200 motion-safe:active:scale-[0.98] disabled:cursor-not-allowed",
);
const BTN_SECONDARY = cn(
  SECONDARY_BUTTON,
  "inline-flex items-center justify-center gap-2 transition-[background-color,transform,opacity] duration-200 motion-safe:active:scale-[0.98] disabled:cursor-not-allowed",
);
const TEXTAREA =
  "w-full min-w-0 rounded-[14px] border border-line-strong bg-surface px-3.5 py-2.5 font-mono text-xs break-all text-fg outline-none transition-[border-color,box-shadow] duration-200 focus:border-accent-fill focus:ring-[3px] focus:ring-ring/30 disabled:opacity-60";
const CARD =
  "min-w-0 rounded-[26px] bg-surface px-[22px] py-4 shadow-[var(--shadow-hairline)] transition-shadow duration-300";

/**
 * Field-level errors from the HA API: `{ error, fields: [{ field, message }],
 * code: "ha_field_error" }`. The shared settings `apiJson` throws only the
 * top-level sentence, which silently dropped every field message — the
 * operator was told something was wrong but not which input to fix. HA
 * actions therefore go through `haApiJson` below, which keeps the fields.
 */
export type HaFieldError = { field: string; message: string };

/** Which action produced a group of field errors; see HaWorkspace. */
export type HaFieldErrorContext =
  | "cluster"
  | "join-code"
  | "cancel-invitation"
  | "join"
  | "setup-auto"
  | "setup-consent"
  | "config"
  | "preflight"
  | "admission"
  | "sync"
  | "switchover"
  | "leave"
  | "remove-member"
  | "cancel-pending"
  | "pending-peer"
  | "diagnostics"
  | "other";

export type HaFieldErrorGroup = {
  context: HaFieldErrorContext;
  summary: string;
  fields: HaFieldError[];
};

export class HaFieldErrorsError extends Error {
  readonly fields: HaFieldError[];
  constructor(message: string, fields: HaFieldError[]) {
    super(message);
    this.name = "HaFieldErrorsError";
    this.fields = fields;
  }
}

const HARDWARE_FIELDS = [
  "cpu",
  "ram",
  "storage",
  "inodes",
  "arch",
  "platform",
  "docker",
  "filesystem",
] as const;

/** Keep only well-formed entries; a malformed payload must not crash the UI. */
export function parseHaFieldErrors(payload: unknown): HaFieldError[] {
  if (!payload || typeof payload !== "object") return [];
  const raw = (payload as { fields?: unknown }).fields;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const fields: HaFieldError[] = [];
  for (const entry of raw.slice(0, 32)) {
    if (!entry || typeof entry !== "object") continue;
    const { field, message } = entry as { field?: unknown; message?: unknown };
    if (typeof field !== "string" || typeof message !== "string") continue;
    const name = field.trim().slice(0, 64);
    const text = message.trim().slice(0, 500);
    if (!name || !text || seen.has(name)) continue;
    seen.add(name);
    fields.push({ field: name, message: text });
  }
  return fields;
}

/**
 * `apiJson` for HA actions, preserving field errors and the elevation
 * contract: a 403 `elevation_required` still becomes the typed error the
 * password prompt keys on, everything else keeps its field messages.
 */
async function haApiJson<T>(
  url: string,
  init?: { method?: string; body?: unknown },
): Promise<T> {
  const response = await fetch(url, {
    method: init?.method ?? "GET",
    cache: "no-store",
    ...(init?.body === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(init.body),
        }),
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as {
      error?: string;
      code?: string;
      fields?: unknown;
    };
    if (response.status === 403 && payload.code === ELEVATION_REQUIRED_CODE) {
      throw new ElevationRequiredError(
        typeof payload.error === "string" ? payload.error : undefined,
      );
    }
    const message =
      typeof payload.error === "string" && payload.error
        ? payload.error
        : "That didn’t work.";
    const fields = parseHaFieldErrors(payload);
    if (fields.length > 0) throw new HaFieldErrorsError(message, fields);
    throw new Error(message);
  }
  const json = (await response.json().catch(() => ({}))) as { data?: T };
  return json.data as T;
}

/** Plain-language name of a flagged field, for the summary list. */
const HA_FIELD_LABELS: Record<string, string> = {
  port: "Port",
  localHost: "This node's LAN/Tailscale address",
  localPort: "This node's port",
  peerEndpoint: "Peer endpoint (address and port)",
  localEndpoint: "This node's endpoint (address and port)",
  peerNodeId: "Peer node ID",
  planDigest: "Plan digest",
  filesRoot: "Files root on this node",
  stagingRoot: "Staging root on this node",
  code: "Join code",
  joinCode: "Join code",
  autoSetup: "Automated setup consent",
  transfer: "Pasted JSON from the other node",
  evidence: "Pasted JSON from the other node",
  receipt: "Pasted JSON from the other node",
  acknowledgment: "Pasted JSON from the other node",
  cpu: "CPU cores",
  ram: "Memory (RAM)",
  storage: "Free storage",
  inodes: "Free inodes",
  arch: "CPU architecture",
  platform: "Operating system",
  docker: "Docker engine",
  filesystem: "Filesystem",
};

function haFieldLabel(context: HaFieldErrorContext, field: string): string {
  // A few names mean different inputs depending on the action that flagged them.
  if (field === "host") {
    return context === "config"
      ? "This node's LAN/Tailscale address"
      : "LAN/Tailscale address of this node";
  }
  if (field === "peerHost") {
    return context === "setup-auto"
      ? "Standby node's IP address"
      : context === "config"
        ? "Peer LAN/Tailscale address"
        : "Other node's IP address";
  }
  if (field === "peerPort") {
    return context === "setup-auto" ? "Standby HA port" : "Peer port";
  }
  // Unknown fields are summarised under their API name, never dropped.
  return HA_FIELD_LABELS[field] ?? field;
}

function roleTone(status: HaStatus): Tone {
  if (!status.enabled) return "off";
  if (status.sharedWrites) return "ok";
  if (status.role === "standby") return "info";
  return "warn";
}

function roleLabel(status: HaStatus): string {
  if (!status.enabled) return "HA off";
  switch (status.role) {
    case "primary":
      return "Active node";
    case "standby":
      return "Standby node";
    case "quarantined":
      return "Quarantined";
    case "standalone":
      return "Not clustered yet";
    default:
      return "HA blocked";
  }
}

function healthLabel(status: HaStatus): { text: string; tone: Tone } {
  if (!status.enabled) return { text: "Single node", tone: "off" };
  if (status.sharedWrites) return { text: "Healthy · writing", tone: "ok" };
  if (status.role === "standby") return { text: "Protected · not writing", tone: "info" };
  if (status.role === "standalone") return { text: "Waiting to cluster", tone: "warn" };
  return { text: "Blocked · not writing", tone: "bad" };
}

type StepState = "done" | "current" | "waiting" | "blocked";

const STEPS = [
  { title: "Create or join", hint: "Create here, or pick the other server and paste its code" },
  { title: "Approve", hint: "One click — checks and setup run automatically" },
  { title: "Sync & failover", hint: "Sync now, or hand over manually" },
] as const;

/**
 * Where the operator is in the flow, from what the status contract actually
 * reports. Admission progress itself is not in the contract, so a configured
 * two-member cluster is the signal that steps 2–3 are behind us.
 */
function stepStates(status: HaStatus, configured: boolean): StepState[] {
  if (!status.enabled) return ["blocked", "waiting", "waiting"];
  if (status.role === "standalone" || !status.clusterId) {
    const enrollment = status.enrollment?.status;
    if (
      enrollment === "prepared" ||
      enrollment === "claiming" ||
      enrollment === "claimed" ||
      enrollment === "admission-received"
    ) {
      return ["done", "current", "waiting"];
    }
    return ["current", "waiting", "waiting"];
  }
  if (!configured) return ["done", "current", "waiting"];
  if (status.members.length < 2) return ["done", "current", "waiting"];
  return ["done", "done", "current"];
}

const STEP_CHIP: Record<StepState, { text: string; tone: Tone }> = {
  done: { text: "Done", tone: "ok" },
  current: { text: "You are here", tone: "info" },
  waiting: { text: "Up next", tone: "off" },
  blocked: { text: "Needs setup", tone: "warn" },
};

function Spinner() {
  return (
    <span
      aria-hidden
      className="size-4 shrink-0 rounded-full border-2 border-current border-t-transparent motion-safe:animate-homeio-spin"
    />
  );
}

/** Indeterminate progress while an operation runs; the backend reports stages, not percentages. */
function OperationProgress({ label, stage }: { label: string; stage?: string }) {
  const stages = ["prepared", "isolated", "checkpointed", "committed"] as const;
  const stageIndex = stage ? stages.indexOf(stage as (typeof stages)[number]) : -1;
  return (
    <div
      role="status"
      aria-live="polite"
      className="rounded-2xl bg-info-soft px-4 py-3 text-info-ink motion-safe:animate-homeio-in"
    >
      <div className="flex flex-wrap items-center gap-2 text-sm font-extrabold">
        <Spinner />
        <span className="min-w-0">{label}</span>
        {stage ? <Chip tone="info">{stage}</Chip> : null}
      </div>
      <div
        role="progressbar"
        aria-label={label}
        className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-surface/70"
      >
        <div className="h-full w-2/5 rounded-full bg-accent-fill motion-safe:animate-homeio-slide" />
      </div>
      {stageIndex >= 0 ? (
        <ol className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 text-xs font-bold">
          {stages.map((name, index) => (
            <li
              key={name}
              aria-current={index === stageIndex ? "step" : undefined}
              className={cn(
                "transition-opacity duration-300",
                index < stageIndex && "opacity-60",
                index === stageIndex && "underline underline-offset-2",
                index > stageIndex && "opacity-45",
              )}
            >
              {index < stageIndex ? "✓ " : ""}
              {name}
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

function Stepper({ states }: { states: StepState[] }) {
  return (
    <ol
      aria-label="High availability setup progress"
      className="grid grid-cols-3 gap-2"
    >
      {STEPS.map((step, index) => {
        const state = states[index];
        return (
          <li
            key={step.title}
            aria-current={state === "current" ? "step" : undefined}
            className={cn(
              "flex min-w-0 items-start gap-2.5 rounded-[20px] bg-surface px-3.5 py-3 shadow-[var(--shadow-hairline)] transition-[opacity,box-shadow] duration-300",
              state === "waiting" && "opacity-70",
              state === "current" && "ring-2 ring-accent-fill/60",
            )}
          >
            <span
              aria-hidden
              className={cn(
                "flex size-7 shrink-0 items-center justify-center rounded-full text-[13px] font-extrabold transition-colors duration-300",
                state === "done" && "bg-ok-soft text-ok-ink",
                state === "current" && "bg-accent-fill text-white",
                state === "waiting" && "bg-surface-2 text-fg-2",
                state === "blocked" && "bg-warn-soft text-warn-ink",
              )}
            >
              {state === "done" ? "✓" : index + 1}
            </span>
            <span className="flex min-w-0 flex-col gap-px">
              <span className="text-sm leading-snug font-extrabold">{step.title}</span>
              <span className="text-xs leading-snug font-semibold text-fg-2">{step.hint}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function StepCard({
  index,
  state,
  children,
}: {
  index: number;
  state: StepState;
  children: ReactNode;
}) {
  const chip = STEP_CHIP[state];
  return (
    <section
      aria-label={`Step ${index + 1}: ${STEPS[index].title}`}
      className={cn(
        CARD,
        "motion-safe:animate-homeio-in",
        state === "current" && "ring-2 ring-accent-fill/50",
      )}
      style={{ animationDelay: `${index * 60}ms` }}
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <span
          aria-hidden
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-full text-sm font-extrabold transition-colors duration-300",
            state === "done" && "bg-ok-soft text-ok-ink",
            state === "current" && "bg-accent-fill text-white",
            state === "waiting" && "bg-surface-2 text-fg-2",
            state === "blocked" && "bg-warn-soft text-warn-ink",
          )}
        >
          {state === "done" ? "✓" : index + 1}
        </span>
        <h3 className="min-w-0 flex-1 text-base font-extrabold">{STEPS[index].title}</h3>
        <Chip tone={chip.tone}>{chip.text}</Chip>
      </div>
      <div className="mt-3 flex min-w-0 flex-col gap-3">{children}</div>
    </section>
  );
}

/** Raw JSON / digest material: one tap away, never the first thing on screen. */
function Advanced({
  title,
  children,
  openWhen = false,
}: {
  title: string;
  children: ReactNode;
  /** Open when a field inside is flagged, or its error stays hidden. */
  openWhen?: boolean;
}) {
  const detailsRef = useRef<HTMLDetailsElement | null>(null);
  useEffect(() => {
    if (openWhen && detailsRef.current) detailsRef.current.open = true;
  }, [openWhen]);
  return (
    <details ref={detailsRef} className="group min-w-0 rounded-2xl bg-bg px-4 py-3">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-extrabold select-none [&::-webkit-details-marker]:hidden">
        <span
          aria-hidden
          className="text-fg-2 transition-transform duration-200 group-open:rotate-90 motion-reduce:transition-none"
        >
          ›
        </span>
        {title}
      </summary>
      <div className="mt-3 flex min-w-0 flex-col gap-3 motion-safe:animate-homeio-in">
        {children}
      </div>
    </details>
  );
}

function Row({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-4 py-2">
      <span className="shrink-0 text-sm font-bold text-fg-2">{label}</span>
      <span title={title ?? value} className="min-w-0 truncate text-right text-sm font-extrabold">
        {value}
      </span>
    </div>
  );
}

function FieldErrors({ id, errors }: { id: string; errors?: string[] }) {
  if (!errors || errors.length === 0) return null;
  return (
    <span id={id} className="flex flex-col gap-0.5">
      {errors.map((message) => (
        <span key={message} className="text-xs font-bold text-danger-ink">
          {message}
        </span>
      ))}
    </span>
  );
}

function TextField(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: string;
  inputMode?: "numeric" | "text";
  /** Field-level messages from the API, shown under this input. */
  errors?: string[];
}) {
  const id = useId();
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const hasErrors = Boolean(props.errors?.length);
  const describedBy =
    [hasErrors ? errorId : null, props.hint ? hintId : null].filter(Boolean).join(" ") ||
    undefined;
  // Errors/hints sit outside the <label>: inside it they would become part
  // of the input's accessible name, which changes as errors come and go.
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-bold text-fg-2">
        {props.label}
      </label>
      <input
        id={id}
        value={props.value}
        placeholder={props.placeholder}
        inputMode={props.inputMode}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        aria-invalid={hasErrors || undefined}
        aria-describedby={describedBy}
        onChange={(event) => props.onChange(event.target.value)}
        className={cn(
          FIELD,
          "aria-invalid:border-danger-ink aria-invalid:shadow-[inset_0_0_0_1px_var(--danger-ink)]",
        )}
      />
      <FieldErrors id={errorId} errors={props.errors} />
      {props.hint ? (
        <span id={hintId} className="text-xs font-medium text-fg-2">
          {props.hint}
        </span>
      ) : null}
    </div>
  );
}

function JsonBox(props: {
  label: string;
  value: string;
  onChange?: (value: string) => void;
  readOnly?: boolean;
  placeholder?: string;
  /** Field-level messages from the API, shown under this input. */
  errors?: string[];
}) {
  const id = useId();
  const errorId = `${id}-error`;
  const hasErrors = Boolean(props.errors?.length);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-bold text-fg-2">
        {props.label}
      </label>
      <textarea
        id={id}
        value={props.value}
        readOnly={props.readOnly}
        placeholder={props.placeholder}
        rows={4}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        aria-invalid={hasErrors || undefined}
        aria-describedby={hasErrors ? errorId : undefined}
        onChange={(event) => props.onChange?.(event.target.value)}
        className={cn(
          TEXTAREA,
          "aria-invalid:border-danger-ink aria-invalid:shadow-[inset_0_0_0_1px_var(--danger-ink)]",
        )}
      />
      <FieldErrors id={errorId} errors={props.errors} />
    </div>
  );
}

/**
 * An issued-but-unclaimed invitation, driven by durable enrollment status so
 * it survives a reload. The code itself is shown once: after a reload only
 * the cancel path remains, never a re-displayed secret.
 */
function IssuedInvitation({
  code,
  busy,
  onCancel,
}: {
  code: string | null;
  busy: boolean;
  onCancel: () => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-2xl bg-bg px-4 py-3 motion-safe:animate-homeio-in">
      <p className="text-sm font-bold text-fg-2">Waiting for the standby to connect.</p>
      {code ? (
        <>
          <JsonBox
            label="Join code (single use; expires in 10 minutes). Treat it as a secret."
            value={code}
            readOnly
          />
          <div>
            <button
              type="button"
              className={BTN_SECONDARY}
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(code)
                  .then(() => setCopied(true))
                  .catch(() => setCopied(false));
              }}
            >
              {copied ? "Copied ✓" : "Copy join code"}
            </button>
          </div>
        </>
      ) : (
        <p className="text-xs font-semibold text-fg-2">
          The code is only shown once. Cancel this unused invitation to create a new one.
        </p>
      )}
      <div>
        <button type="button" className={BTN_SECONDARY} disabled={busy} onClick={onCancel}>
          Cancel invitation
        </button>
      </div>
    </div>
  );
}

type ConfirmKind = "switchover" | "failback" | "discard-pending" | "leave" | "remove-member";

const CONFIRMS: Record<
  ConfirmKind,
  { title: string; body: string; action: string }
> = {
  switchover: {
    title: "Fail over to the standby?",
    body: "Protected apps and shared jobs on this node stop, a final verified checkpoint is sent to the standby, and only then does the standby become the active node. Expect a short interruption. This node is then quarantined until reverse replication from the new active node completes. You'll need your password again.",
    action: "Fail over now",
  },
  failback: {
    title: "Fail back to the other node?",
    body: "The same signed handoff runs in reverse: this node quiesces, sends a final verified checkpoint, and the other node becomes active again. Stale data never overwrites newer data. Expect a short interruption, and this node stays quarantined until reverse replication completes. You'll need your password again.",
    action: "Fail back now",
  },
  leave: {
    title: "Leave HA / reset this node?",
    body: "This node leaves the cluster and returns to standalone with a fresh HA identity, so it can rejoin with IP + join code. Your app data, files and database are NOT deleted — only HA records are archived on this node. If both nodes think they are the active node, keep one, reset the other here, then rejoin. You'll need your password again.",
    action: "Leave / reset this node",
  },
  "remove-member": {
    title: "Remove the other member?",
    body: "The other node is removed from the cluster and its trust is revoked, so it can no longer sync or receive a failover. Its data is not deleted. It should also use Leave / reset before rejoining. You'll need your password again.",
    action: "Remove member",
  },
  "discard-pending": {
    title: "Discard the pending checkpoint?",
    body: "The staged, uncommitted checkpoint on this node is thrown away so a fresh sync can start. Committed history and live data are not touched. You'll need your password again.",
    action: "Discard pending checkpoint",
  },
};

type HaSetupDefaults = {
  localHost: string;
  localPort: number;
  filesRoot: string;
  stagingRoot: string;
} | null;

function HardwarePanel({
  hardware,
  loading,
}: {
  hardware: { ok: boolean; items: { id: string; label: string; ok: boolean; required: string; actual: string; fix?: string }[] } | undefined;
  loading: boolean;
}) {
  if (loading) {
    return <p className="text-xs font-semibold text-fg-2">Checking this machine meets the HA minimum spec…</p>;
  }
  if (!hardware || !Array.isArray(hardware.items)) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-2xl bg-bg px-4 py-3" aria-label="Hardware check">
      <p className="text-sm font-extrabold text-fg">
        Hardware check: {hardware.ok ? "this machine can join" : "below minimum spec — joining is blocked"}
      </p>
      {hardware.items.map((item) => (
        <p key={item.id} className="text-xs font-semibold text-fg-2">
          {item.ok ? "✓" : "✗"} {item.label}: needs {item.required}; this machine has {item.actual}.
          {!item.ok && item.fix ? ` ${item.fix}` : ""}
        </p>
      ))}
    </div>
  );
}


/** Bottom toast: exact reason + next step. Errors persist until dismissed. */
function HaToast({ error, fieldGroups, done, dismissed, onDismiss }: {
  error: string | null;
  fieldGroups: HaFieldErrorGroup[];
  done: string | null;
  dismissed: string | null;
  onDismiss: (key: string) => void;
}) {
  const fieldText = fieldGroups.map((g) => `${g.summary} ${g.fields.map((f) => `${haFieldLabel(g.context, f.field)}: ${f.message}`).join(" ")} Fix the flagged fields, then try again.`).join(" ");
  const message = error ?? (fieldText || null) ?? done;
  const isError = Boolean(error || fieldText);
  useEffect(() => {
    if (!message || isError) return;
    const t = setTimeout(() => onDismiss(message), 8000);
    return () => clearTimeout(t);
  }, [message, isError, onDismiss]);
  if (!message || dismissed === message) return null;
  return (
    <div role={isError ? "alert" : "status"} data-testid="ha-toast"
      className="fixed inset-x-3 bottom-3 z-50 mx-auto flex max-w-xl items-start gap-3 rounded-2xl bg-fg px-4 py-3 text-sm font-semibold text-bg shadow-2xl sm:inset-x-auto sm:right-5 sm:mx-0">
      <span aria-hidden>{isError ? "⚠" : "✓"}</span>
      <p className="min-w-0 flex-1">{message}</p>
      <button type="button" aria-label="Dismiss" className="shrink-0 font-extrabold" onClick={() => onDismiss(message)}>✕</button>
    </div>
  );
}

function HaWorkspace({
  status,
  configured,
  savedConfig,
  defaults,
  refreshing,
  onRefresh,
}: {
  status: HaStatus;
  configured: boolean;
  savedConfig: Record<string, unknown> | null;
  defaults: HaSetupDefaults;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const queryClient = useQueryClient();
  const { runElevated } = useElevation();
  const [host, setHost] = useState("");
  const [port, setPort] = useState("47821");
  const [joinCode, setJoinCode] = useState("");
  const [autoSetupConsent, setAutoSetupConsent] = useState(true);
  const [peerIp, setPeerIp] = useState("");
  const [discovered, setDiscovered] = useState<{ host: string; source: string }[] | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [autoIssues, setAutoIssues] = useState<string[] | null>(null);
  const [standbyIp, setStandbyIp] = useState("");
  const [configSaveNotice, setConfigSaveNotice] = useState<{
    message: string; restartRequired: boolean;
  } | null>(null);
  const [standbyPort, setStandbyPort] = useState("");
  const [issuedCode, setIssuedCode] = useState<{ code: string; invitationId: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionDone, setActionDone] = useState<string | null>(null);
  const [toastDismissed, setToastDismissed] = useState<string | null>(null);
  /**
   * Field errors, grouped by the action that produced them. A group is
   * preserved across other actions (starting, failing or succeeding): it
   * clears only when its flagged input is edited, or when that same action
   * later succeeds. A fresh failure of the same action replaces its group.
   */
  const [fieldErrorGroups, setFieldErrorGroups] = useState<HaFieldErrorGroup[]>([]);

  const clearFieldErrors = (
    context: HaFieldErrorContext | readonly HaFieldErrorContext[],
    fields?: readonly string[],
  ) => {
    const contexts: readonly HaFieldErrorContext[] =
      typeof context === "string" ? [context] : context;
    setFieldErrorGroups((groups) =>
      groups.flatMap((group) => {
        if (!contexts.includes(group.context)) return [group];
        if (!fields) return [];
        const remaining = group.fields.filter((entry) => !fields.includes(entry.field));
        return remaining.length > 0 ? [{ ...group, fields: remaining }] : [];
      }),
    );
  };

  /** Messages flagged for one input, by action context + API field name. */
  const fieldErrorsFor = (
    context: HaFieldErrorContext | readonly HaFieldErrorContext[],
    ...fields: string[]
  ): string[] | undefined => {
    const contexts: readonly HaFieldErrorContext[] =
      typeof context === "string" ? [context] : context;
    const messages = fieldErrorGroups
      .filter((group) => contexts.includes(group.context))
      .flatMap((group) => group.fields)
      .filter((entry) => fields.includes(entry.field))
      .map((entry) => entry.message);
    const unique = [...new Set(messages)];
    return unique.length > 0 ? unique : undefined;
  };

  /**
   * An input's onChange that also clears that input's field errors: editing
   * is the operator addressing the message, so it should not linger.
   */
  const editField =
    (
      setValue: (value: string) => void,
      context: HaFieldErrorContext | readonly HaFieldErrorContext[],
      ...fields: string[]
    ) =>
    (value: string) => {
      setValue(value);
      if (fields.length > 0) clearFieldErrors(context, fields);
    };
  const autoSetupErrorId = useId();
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null);

  // Peer/dataset configuration + admission transfer state.
  const [peerHost, setPeerHost] = useState("");
  const [peerPort, setPeerPort] = useState("47821");
  const [localHost, setLocalHost] = useState("");
  const [localPort, setLocalPort] = useState("47821");
  const [peerNodeId, setPeerNodeId] = useState("");
  const [filesRoot, setFilesRoot] = useState("");
  const [stagingRoot, setStagingRoot] = useState("");
  const [planDigest, setPlanDigest] = useState("");
  const [transfer, setTransfer] = useState("");
  const [output, setOutput] = useState("");
  const show = (value: unknown) => setOutput(JSON.stringify(value, null, 2));
  const parseTransfer = () => JSON.parse(transfer) as Record<string, unknown>;

  // Auto-fill safe defaults (this node's endpoint/roots, pending peer ID);
  // the operator can still edit every field before saving manually.
  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current || !defaults) return;
    prefilled.current = true;
    setHost((value) => value || defaults.localHost);
    setLocalHost((value) => value || defaults.localHost);
    setLocalPort(String(defaults.localPort));
    setFilesRoot((value) => value || defaults.filesRoot);
    setStagingRoot((value) => value || defaults.stagingRoot);
  }, [defaults]);
  const hydratedConfig = useRef<string | null>(null);
  useEffect(() => {
    if (!savedConfig) return;
    const key = JSON.stringify(savedConfig);
    if (hydratedConfig.current === key) return;
    hydratedConfig.current = key;
    const peer = savedConfig.peerEndpoint as { host?: string; port?: number } | undefined;
    const local = savedConfig.localEndpoint as { host?: string; port?: number } | undefined;
    if (peer?.host) {
      setPeerHost(peer.host);
      // Step 2's standby address starts from the saved peer endpoint so a
      // stale subnet is visible and editable before Approve & finish.
      setStandbyIp((value) => value || peer.host!);
    }
    if (peer?.port) {
      setPeerPort(String(peer.port));
      setStandbyPort((value) => value || String(peer.port));
    }
    if (local?.host) { setLocalHost(local.host); setHost(local.host); }
    if (local?.port) { setLocalPort(String(local.port)); setPort(String(local.port)); }
    if (typeof savedConfig.peerNodeId === "string") setPeerNodeId(savedConfig.peerNodeId);
    const roots = savedConfig.sourceRoots as Record<string, string> | undefined;
    if (roots?.files) setFilesRoot(roots.files);
    const staging = savedConfig.stagingRoots as Record<string, string> | undefined;
    if (staging?.files) setStagingRoot(staging.files.replace(/\/files$/, ""));
    if (typeof savedConfig.planDigest === "string") setPlanDigest(savedConfig.planDigest);
  }, [savedConfig]);
  useEffect(() => {
    if (status.enrollment?.status === "pending") {
      setPeerNodeId((value) => value || (status.enrollment as { nodeId: string }).nodeId);
      const setupPort = (status.enrollment as { setupPort?: number }).setupPort;
      if (setupPort) setStandbyPort((value) => value || String(setupPort));
    }
  }, [status.enrollment]);

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.haStatus }),
      queryClient.invalidateQueries({ queryKey: CONFIG_QUERY_KEY }),
    ]);
  };
  // One action at a time, including while the password prompt or the refresh
  // is outstanding: a second click must not replay a claim, code or handoff.
  // runElevated turns an elevation refusal into the shared password prompt
  // and retries once; cancelling that prompt is not an error to report.
  const run = async (
    action: () => Promise<unknown>,
    doneText?: string,
    context: HaFieldErrorContext = "other",
  ) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setActionError(null);
    setActionDone(null);
    // Field errors are deliberately not cleared here: they describe inputs
    // that are still unfixed until edited or this action succeeds.
    try {
      await runElevated(action);
      clearFieldErrors(context);
      if (doneText) setActionDone(doneText);
    } catch (error) {
      if (isElevationCancelled(error)) return;
      if (error instanceof HaFieldErrorsError) {
        setFieldErrorGroups((groups) => [
          ...groups.filter((group) => group.context !== context),
          { context, summary: error.message, fields: error.fields },
        ]);
      } else {
        setActionError(error instanceof Error ? error.message : "That didn't work.");
      }
    } finally {
      try { await refresh(); } finally { running.current = false; setBusy(false); }
    }
  };

  const createCluster = useMutation({
    mutationFn: () => haApiJson<HaStatus>("/api/v1/settings/ha/cluster", { method: "POST", body: {} }),
  });
  const issueCode = useMutation({
    mutationFn: () =>
      haApiJson<{ code: string; invitationId: string }>("/api/v1/settings/ha/join-code", {
        method: "POST",
        body: { host, port: Number(port) },
      }),
  });
  const cancelCode = useMutation({
    mutationFn: (invitationId: string) =>
      haApiJson("/api/v1/settings/ha/join-code", {
        method: "DELETE",
        body: { invitationId },
      }),
  });
  const claimCode = useMutation({
    mutationFn: () =>
      haApiJson<{ status: "claimed" }>("/api/v1/settings/ha/join", {
        method: "POST",
        body: { code: joinCode.trim(), autoSetup: autoSetupConsent, peerHost: peerIp.trim() || undefined },
      }),
  });
  const enrollment = status.enrollment?.status ?? "none";
  const joining = enrollment !== "none";
  const invitationActive =
    enrollment === "issued" || enrollment === "pending" || enrollment === "unavailable";
  const syncNow = useMutation({
    mutationFn: () => haApiJson("/api/v1/settings/ha/sync", { method: "POST", body: {} }),
  });
  const switchover = useMutation({
    mutationFn: (kind: "switchover" | "failback") =>
      haApiJson("/api/v1/settings/ha/switchover", { method: "POST", body: { kind } }),
  });
  const setupAction = useMutation({
    mutationFn: (request: { url: string; body: Record<string, unknown> }) =>
      haApiJson(request.url, { method: "POST", body: request.body }),
  });

  const autoSetup = useMutation({
    mutationFn: () =>
      haApiJson<{ allowed: boolean; issues?: { code?: string; severity?: string }[] }>(
        "/api/v1/settings/ha/setup-auto",
        {
          method: "POST",
          body: {
            peerHost: standbyIp.trim() || undefined,
            peerPort: standbyPort.trim() ? Number(standbyPort) : undefined,
          },
        },
      ),
  });
  const grantConsent = useMutation({
    mutationFn: () =>
      haApiJson<{ status: "consented" }>("/api/v1/settings/ha/setup-consent", {
        method: "POST",
        body: {},
      }),
  });

  const hardware = useQuery({
    queryKey: ["ha", "hardware"],
    queryFn: () =>
      apiJson<{ ok: boolean; items: { id: string; label: string; ok: boolean; required: string; actual: string; fix?: string }[] }>(
        "/api/v1/settings/ha/hardware",
      ),
    enabled: status.enabled,
  });
  const leaveReset = useMutation({
    mutationFn: () =>
      haApiJson<{ reset: boolean; reason?: string }>("/api/v1/settings/ha/reset", { method: "POST", body: {} }),
  });
  const removeMember = useMutation({
    mutationFn: (peerNodeId: string) =>
      haApiJson<{ removed: boolean; reason?: string }>("/api/v1/settings/ha/remove-member", {
        method: "POST",
        body: { peerNodeId },
      }),
  });
  const cancelPending = useMutation({
    mutationFn: () =>
      haApiJson<{ cancelled: boolean; reason?: string }>("/api/v1/settings/ha/cancel-pending", { method: "POST", body: {} }),
  });
  const otherMember = status.members.find((member) => member !== status.nodeId);

  const states = stepStates(status, configured);
  const pendingLabel = status.operation
    ? `${status.operation.kind === "failback" ? "Failing back" : "Failing over"} — shared writers stay blocked until the handoff finishes.`
    : syncNow.isPending
      ? "Syncing a verified checkpoint to the standby…"
      : switchover.isPending
        ? "Handing over — quiescing, checkpointing, then signing the grant…"
        : createCluster.isPending
          ? "Creating the cluster on this node…"
          : claimCode.isPending
            ? "Joining the cluster…"
            : setupAction.isPending
              ? "Working — this step re-verifies everything locally…"
              : issueCode.isPending
                ? "Creating a single-use join code…"
                : cancelCode.isPending
                  ? "Cancelling the unused invitation…"
                  : null;

  const operationsBlocked =
    status.role !== "primary"
      ? status.enabled
        ? "Sync and failover run from the active node. This node is not active, so these stay off here."
        : "Turn HA on first (step 1), then these controls wake up on the active node."
      : status.operation
        ? "A handoff is already running. Wait for it to finish before starting another."
        : !status.sharedWrites
          ? "This node is not the verified writer right now, so sync and failover stay off. Check the other node is reachable, then refresh."
          : status.members.length < 2
            ? "There is no second member yet — add the standby in steps 1–2 before syncing or failing over."
            : !configured
              ? "Finish Approve in step 2 first — setup saves the peer configuration automatically."
              : null;
  const operationsDisabled = operationsBlocked !== null;

  const runSetup = (
    request: { url: string; body: Record<string, unknown> },
    doneText: string,
  ) =>
    void run(
      async () => {
        const result = await setupAction.mutateAsync(request) as {
          message?: string; restartRequired?: boolean;
        };
        show(result);
        if (request.url.endsWith("/config") && result?.message) {
          setConfigSaveNotice({
            message: result.message,
            restartRequired: result.restartRequired === true,
          });
        }
      },
      doneText,
      request.url.endsWith("/config")
        ? "config"
        : request.url.endsWith("/preflight")
          ? "preflight"
          : "admission",
    );

  const confirmRun = () => {
    const kind = confirm;
    setConfirm(null);
    if (kind === "switchover" || kind === "failback") {
      void run(
        () => switchover.mutateAsync(kind),
        kind === "failback" ? "Failback finished." : "Failover finished.",
        "switchover",
      );
    } else if (kind === "leave") {
      void run(async () => {
        const result = await leaveReset.mutateAsync();
        if (!result.reset) throw new Error(result.reason ?? "Leave is blocked in the current state.");
        setIssuedCode(null);
        setJoinCode("");
      }, "This node left HA and is standalone again. App data was not deleted. Rejoin any time with the other node's IP + join code.", "leave");
    } else if (kind === "remove-member" && otherMember) {
      void run(async () => {
        const result = await removeMember.mutateAsync(otherMember);
        if (!result.removed) throw new Error(result.reason ?? "Member removal is blocked.");
      }, "Member removed and its trust revoked.", "remove-member");
    } else if (kind === "discard-pending") {
      runSetup(
        { url: "/api/v1/settings/ha/admission", body: { action: "discard-pending" } },
        "Pending checkpoint discarded.",
      );
    }
  };

  return (
    <>
      {pendingLabel ? (
        <OperationProgress label={pendingLabel} stage={status.operation?.stage} />
      ) : null}
      {actionError ? (
        <Notice tone="bad">
          {actionError === "This action needs your password again"
            ? "Re-enter your password (lock and unlock, or sign in again), then retry."
            : actionError}
        </Notice>
      ) : null}
      {fieldErrorGroups.length > 0 ? (
        <div
          role="alert"
          data-testid="ha-field-error-summary"
          className="rounded-2xl bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink"
        >
          {fieldErrorGroups.map((group) => (
            <div key={group.context} className="flex flex-col gap-1">
              <p>{group.summary}</p>
              <ul className="list-disc pl-5">
                {group.fields.map((entry) => (
                  <li key={entry.field}>
                    <strong>{haFieldLabel(group.context, entry.field)}:</strong>{" "}
                    {entry.message}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <p className="mt-1">Fix the flagged fields below, then try again.</p>
        </div>
      ) : null}
      {actionDone && !pendingLabel ? <Notice tone="info">{actionDone}</Notice> : null}
      <HaToast
        error={actionError}
        fieldGroups={fieldErrorGroups}
        done={actionDone}
        dismissed={toastDismissed}
        onDismiss={setToastDismissed}
      />
      {status.enabled ? (
        <Notice tone="info">
          Experimental: pairing alone does not approve a standby or replicate data.
        </Notice>
      ) : null}

      <Stepper states={states} />

      {/* Step 1 — create or join */}
      <StepCard index={0} state={states[0]}>
        {!status.enabled ? (
          <>
            <p className="text-sm font-semibold text-fg-2">
              High availability is off on this node. To turn it on, set{" "}
              <code className="font-mono text-[13px] font-bold text-fg">HOMEIO_HA_ENABLED=true</code>{" "}
              and{" "}
              <code className="font-mono text-[13px] font-bold text-fg">HOMEIO_HA_STATE_DIR</code>{" "}
              to a private, node-local directory on each node, then restart Homeio. Creating or
              joining a cluster appears here once HA is enabled.
            </p>
            <Notice>
              Heads up: enabling HA blocks shared writers on a node until it is a verified active
              node (or you turn HA off again). Enable it when you are ready to create or join.
            </Notice>
          </>
        ) : status.role === "standalone" && joining ? (
          <>
            <p className="text-sm font-semibold text-fg-2">
              An enrollment is already in progress on this node, so creating a new cluster or
              joining again is off — either would orphan the pairing record. Finish precheck and
              admission in step 2 to become a real standby; the enrollment state is shown in
              Cluster details above.
            </p>
            {enrollment === "claiming" ? (
              <Notice>
                The claim outcome is unknown. Check the active node before retrying, and do not
                reset either node — the pairing may already be recorded there.
              </Notice>
            ) : enrollment === "unavailable" ? (
              <Notice>
                Enrollment status could not be read. Refresh before retrying anything; do not
                create or join over the top of it.
              </Notice>
            ) : null}
          </>
        ) : status.role === "standalone" ? (
          <>
            <p className="text-sm font-semibold text-fg-2">
              This node is ready. Either start a new cluster here — this node becomes the active
              writer — or join the cluster your other node already started. You&apos;ll need your
              password again.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={BTN_PRIMARY}
                disabled={busy || createCluster.isPending}
                onClick={() =>
                  void run(
                    () => createCluster.mutateAsync(),
                    "Cluster created. Next, make a join code for the standby.",
                    "cluster",
                  )
                }
              >
                {createCluster.isPending ? <Spinner /> : null}
                {createCluster.isPending ? "Creating…" : "Create cluster on this node"}
              </button>
            </div>
            <div className="flex items-center gap-3" aria-hidden>
              <span className="h-px flex-1 bg-line" />
              <span className="text-xs font-extrabold tracking-wide text-fg-2 uppercase">or join</span>
              <span className="h-px flex-1 bg-line" />
            </div>
            <HardwarePanel hardware={hardware.data} loading={hardware.isPending} />
            {fieldErrorsFor("join", ...HARDWARE_FIELDS) ? (
              <div
                data-testid="ha-hardware-field-errors"
                className="flex flex-col gap-0.5 rounded-2xl bg-danger-soft px-4 py-3"
              >
                {fieldErrorsFor("join", ...HARDWARE_FIELDS)?.map((message) => (
                  <p key={message} className="text-xs font-bold text-danger-ink">
                    {message}
                  </p>
                ))}
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={BTN_SECONDARY} disabled={discovering}
                onClick={async () => {
                  setDiscovering(true);
                  try {
                    const r = await haApiJson<{ candidates: { host: string; source: string }[] }>("/api/v1/settings/ha/discover");
                    setDiscovered(r.candidates);
                    if (r.candidates.length === 1) setPeerIp(r.candidates[0].host);
                  } catch { setDiscovered([]); } finally { setDiscovering(false); }
                }}>
                {discovering ? <Spinner /> : null}{discovering ? "Searching…" : "Find the other server"}
              </button>
              {discovered?.map((c) => (
                <button key={c.host} type="button" className={BTN_SECONDARY} onClick={() => setPeerIp(c.host)}>
                  {c.host} ({c.source})
                </button>
              ))}
              {discovered !== null && discovered.length === 0 ? (
                <span className="text-xs font-semibold text-fg-2">None found on this network — enter its IP below. Discovery only finds servers with HA on; the join code still proves identity.</span>
              ) : null}
            </div>
            <TextField
              label="Other node's IP address"
              value={peerIp}
              onChange={editField(setPeerIp, "join", "peerHost")}
              placeholder="192.168.1.10"
              hint="The active node's LAN or Tailscale IP. Everything else is set up automatically."
              errors={fieldErrorsFor("join", "peerHost")}
            />
            <JsonBox
              label="Paste a join code from the active node"
              value={joinCode}
              onChange={editField(setJoinCode, "join", "code", "joinCode")}
              placeholder="The single-use code from the other node's step 1"
              errors={fieldErrorsFor("join", "code", "joinCode")}
            />
            <div className="flex min-w-0 flex-col gap-1.5">
              <label className="flex min-w-0 items-start gap-2.5 text-sm font-semibold text-fg-2">
                <input
                  type="checkbox"
                  checked={autoSetupConsent}
                  aria-invalid={fieldErrorsFor("join", "autoSetup") ? true : undefined}
                  aria-describedby={
                    fieldErrorsFor("join", "autoSetup") ? autoSetupErrorId : undefined
                  }
                  onChange={(event) => {
                    setAutoSetupConsent(event.target.checked);
                    clearFieldErrors("join", ["autoSetup"]);
                  }}
                  className="mt-0.5 size-4 shrink-0 accent-accent-fill"
                />
                <span>
                  Let the active node finish setup automatically (precheck, configuration and
                  admission over the pinned connection). Safety checks still run and setup stops
                  if precheck blocks. Uncheck to do every step manually.
                </span>
              </label>
              <FieldErrors
                id={autoSetupErrorId}
                errors={fieldErrorsFor("join", "autoSetup")}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={BTN_SECONDARY}
                disabled={busy || !joinCode.trim() || !peerIp.trim() || claimCode.isPending || hardware.data?.ok === false}
                onClick={() =>
                  void run(
                    async () => {
                      await claimCode.mutateAsync();
                      setJoinCode("");
                    },
                    "Joined provisionally. Finish precheck and admission (step 2) to become a real standby.",
                    "join",
                  )
                }
              >
                {claimCode.isPending ? <Spinner /> : null}
                {claimCode.isPending ? "Joining…" : "Join cluster"}
              </button>
              {hardware.data?.ok === false ? (
                <span className="text-xs font-semibold text-fg-2">
                  This machine is below the minimum spec above, so joining is blocked. Fix the
                  failed items first.
                </span>
              ) : !peerIp.trim() || !joinCode.trim() ? (
                <span className="text-xs font-semibold text-fg-2">
                  Enter the other node&apos;s IP and paste its join code to enable joining.
                </span>
              ) : null}
            </div>
          </>
        ) : status.role === "primary" ? (
          <>
            <p className="text-sm font-semibold text-fg-2">
              This node started the cluster and is the active writer. To add the standby, enter
              this node&apos;s LAN or Tailscale address and create a join code, then paste it into
              step 1 on the other node.
            </p>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_140px]">
              <TextField
                label="LAN/Tailscale address of this node"
                value={host}
                onChange={editField(setHost, "join-code", "host")}
                placeholder="192.168.1.10"
                errors={fieldErrorsFor("join-code", "host")}
              />
              <TextField
                label="Port"
                value={port}
                onChange={editField(setPort, "join-code", "port")}
                inputMode="numeric"
                errors={fieldErrorsFor("join-code", "port")}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={BTN_PRIMARY}
                disabled={
                  busy ||
                  !host.trim() ||
                  issueCode.isPending ||
                  invitationActive ||
                  !Number.isInteger(Number(port)) ||
                  Number(port) < 1 ||
                  Number(port) > 65535
                }
                onClick={() =>
                  void run(async () => {
                    const issued = await issueCode.mutateAsync();
                    setIssuedCode(issued);
                  }, "Join code created — it expires in 10 minutes.", "join-code")
                }
              >
                {issueCode.isPending ? <Spinner /> : null}
                {issueCode.isPending ? "Creating…" : "Create join code"}
              </button>
              {!host.trim() ? (
                <span className="text-xs font-semibold text-fg-2">
                  Enter this node&apos;s address first — the standby uses it to reach back.
                </span>
              ) : invitationActive ? (
                <span className="text-xs font-semibold text-fg-2">
                  An invitation is already active — cancel it below or finish admission
                  before creating another code.
                </span>
              ) : !Number.isInteger(Number(port)) || Number(port) < 1 || Number(port) > 65535 ? (
                <span className="text-xs font-semibold text-fg-2">
                  Port must be a whole number between 1 and 65535.
                </span>
              ) : null}
            </div>
            {enrollment === "pending" ? (
              <Notice tone="info">
                The standby has paired. Approve its admission in step 2 — a new join code cannot
                be created until that finishes.
              </Notice>
            ) : enrollment === "unavailable" ? (
              <Notice>
                Enrollment status could not be read, so creating a join code is paused. Refresh
                before retrying.
              </Notice>
            ) : null}
            {status.enrollment?.status === "issued" ? (
              <IssuedInvitation
                code={
                  issuedCode?.invitationId === status.enrollment.invitationId
                    ? issuedCode.code
                    : null
                }
                busy={busy}
                onCancel={() => {
                  const invitation = status.enrollment;
                  if (invitation?.status === "issued")
                    void run(
                      async () => {
                        await cancelCode.mutateAsync(invitation.invitationId);
                        setIssuedCode(null);
                      },
                      "Invitation cancelled — you can create a new join code.",
                      "cancel-invitation",
                    );
                }}
              />
            ) : null}
          </>
        ) : (
          <p className="text-sm font-semibold text-fg-2">
            {status.role === "standby"
              ? "This node joined the cluster as the standby. Finish precheck and admission below so it can receive verified checkpoints."
              : REASON_TEXT[status.reason] ?? status.reason}
          </p>
        )}
      </StepCard>

      {/* Step 2 — precheck & approve */}
      <StepCard index={1} state={states[1]}>
        <p className="text-sm font-semibold text-fg-2">
          Before the standby is trusted, both nodes check themselves and you approve the result.
          With automated setup this is one click here: both nodes are configured, preflight is
          collected on each, and admission is exchanged over the pinned connection — no JSON to
          carry across. Every check still runs, and it needs your password again.
        </p>
        {status.role === "primary" && enrollment === "pending" ? (
          <div className="flex min-w-0 flex-col gap-2 rounded-2xl bg-bg px-4 py-3">
            {status.enrollment?.status === "pending" ? (
              <>
                <p className="text-sm font-semibold text-fg-2">
                  {status.enrollment.autoSetup ? (
                    <>
                      Confirm the standby&apos;s current IP address below — if its network
                      changed since pairing (for example a new subnet), correct it here and
                      Approve &amp; finish will update the saved configuration on both nodes
                      automatically.
                    </>
                  ) : (
                    <>
                      The standby paired without consenting to automated setup (for example it
                      joined on an older build), so this node does not know where to reach it.
                      That is recoverable: on the standby, open HA settings step 2 and press{" "}
                      <strong>Allow automated setup</strong>, then enter the standby&apos;s IP
                      address here and approve. Setup only proceeds if the standby actually
                      allowed it — consent is never assumed.
                    </>
                  )}
                </p>
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_140px]">
                  <TextField
                    label="Standby node's IP address"
                    value={standbyIp}
                    onChange={editField(setStandbyIp, "setup-auto", "peerHost")}
                    placeholder="192.168.1.11"
                    hint="The standby's LAN or Tailscale IP."
                    errors={fieldErrorsFor("setup-auto", "peerHost")}
                  />
                  <TextField
                    label="Standby HA port"
                    value={standbyPort}
                    onChange={editField(setStandbyPort, "setup-auto", "peerPort")}
                    placeholder="47821"
                    inputMode="numeric"
                    hint="Default 47821."
                    errors={fieldErrorsFor("setup-auto", "peerPort")}
                  />
                </div>
              </>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={BTN_PRIMARY}
                disabled={
                  busy ||
                  autoSetup.isPending ||
                  status.enrollment?.status !== "pending" ||
                  configSaveNotice?.restartRequired ||
                  (!status.enrollment.autoSetup && !standbyIp.trim()) ||
                  (standbyPort.trim() !== "" &&
                    (!Number.isInteger(Number(standbyPort)) ||
                      Number(standbyPort) < 1024 ||
                      Number(standbyPort) > 65535))
                }
                onClick={() =>
                  void run(async () => {
                    setAutoIssues(null);
                    const result = await autoSetup.mutateAsync();
                    if (!result.allowed) {
                      // Reaching precheck means the standby address passed
                      // validation; a stale field error for it would mislead.
                      clearFieldErrors("setup-auto");
                      setAutoIssues(
                        (result.issues ?? []).map(
                          (issue) => issue.code ?? "blocked",
                        ),
                      );
                      throw new Error(
                        "Precheck blocked automated setup — nothing was admitted. See the issues below, fix them, then retry.",
                      );
                    }
                  }, "Setup finished automatically. The standby is admitted — run Sync now in step 3 for the first checkpoint.", "setup-auto")
                }
              >
                {autoSetup.isPending ? <Spinner /> : null}
                {autoSetup.isPending
                  ? "Setting up both nodes…"
                  : "Approve & finish setup automatically"}
              </button>
              {status.enrollment?.status === "pending" &&
              !status.enrollment.autoSetup &&
              !standbyIp.trim() ? (
                <span className="text-xs font-semibold text-fg-2">
                  Enter the standby&apos;s IP address to enable approving.
                </span>
              ) : standbyPort.trim() !== "" &&
                (!Number.isInteger(Number(standbyPort)) ||
                  Number(standbyPort) < 1024 ||
                  Number(standbyPort) > 65535) ? (
                <span className="text-xs font-semibold text-fg-2">
                  Standby HA port must be a whole number between 1024 and 65535.
                </span>
              ) : null}
            </div>
            {autoIssues && autoIssues.length > 0 ? (
              <Notice tone="bad">
                Precheck issues: {autoIssues.join(", ")}. Fix these on the nodes, then retry —
                or use the manual steps below.
              </Notice>
            ) : null}
          </div>
        ) : null}
        {status.role === "standalone" && enrollment === "claimed" ? (
          <div className="flex min-w-0 flex-col gap-2 rounded-2xl bg-bg px-4 py-3">
            {status.enrollment?.status === "claimed" && status.enrollment.autoSetup ? (
              <Notice tone="info">
                Automated setup is allowed on this node. Now open HA settings on the active
                node, step 2, and press Approve &amp; finish setup automatically there — if
                it asks, enter this node&apos;s IP address. This node is paired and waiting
                for admission; nothing else is needed here.
              </Notice>
            ) : (
              <>
                <p className="text-sm font-semibold text-fg-2">
                  This node is paired and waiting for admission. It joined without
                  consenting to automated setup (for example on an older build), so the
                  active node cannot finish setup by itself yet. Allow it here, then approve
                  on the active node — every safety check still runs, and setup stops if
                  precheck blocks. You&apos;ll need your password again.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={BTN_PRIMARY}
                    disabled={busy || grantConsent.isPending}
                    onClick={() =>
                      void run(
                        () => grantConsent.mutateAsync(),
                        "Automated setup allowed on this node. Now open HA settings on the active node, step 2, enter this node's IP address, and press Approve & finish setup automatically.",
                        "setup-consent",
                      )
                    }
                  >
                    {grantConsent.isPending ? <Spinner /> : null}
                    {grantConsent.isPending ? "Allowing…" : "Allow automated setup"}
                  </button>
                </div>
              </>
            )}
          </div>
        ) : null}
        {status.role === "standalone" && enrollment === "claiming" ? (
          <Notice>
            This node&apos;s join outcome is not confirmed yet, so automated setup cannot be
            allowed here yet. Check the pending peer on the active node (its step 2) first,
            and do not reset either node.
          </Notice>
        ) : null}
        <p className="text-xs font-semibold text-fg-2">
          Manual fallback: save endpoints in Expert below, collect preflight on each node, carry the
          JSON across, and approve admission by hand.
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={BTN_SECONDARY}
            disabled={busy || !status.enabled || setupAction.isPending}
            onClick={() =>
              runSetup(
                { url: "/api/v1/settings/ha/preflight", body: {} },
                "Preflight collected — carry the result (Advanced, below) to the other node.",
              )
            }
          >
            Collect preflight
          </button>
          {status.role === "primary" ? (
            <button
              type="button"
              className={BTN_SECONDARY}
              disabled={busy || !status.enabled || setupAction.isPending}
              onClick={() =>
                void run(
                  async () => {
                    show(await haApiJson("/api/v1/settings/ha/join-code"));
                  },
                  undefined,
                  "pending-peer",
                )
              }
            >
              Show pending peer
            </button>
          ) : null}
        </div>
        {status.enabled && status.role !== "primary" ? (
          <p className="text-xs font-semibold text-fg-2">
            The pending-peer check runs on the active node only.
            {enrollment === "claimed"
              ? " This node is paired and waiting for admission — approve on the active node, step 2."
              : enrollment === "claiming"
                ? " This node's join outcome is not confirmed yet — check on the active node, step 2."
                : " Join in step 1 first, then check the pending peer on the active node."}
          </p>
        ) : null}
        {!status.enabled ? (
          <p className="text-xs font-semibold text-fg-2">
            Available once HA is enabled and this node has created or joined a cluster.
          </p>
        ) : null}
        <Advanced
          title="Advanced — evidence, receipts & admission"
          openWhen={Boolean(
            fieldErrorsFor(
              "admission",
              "transfer",
              "evidence",
              "receipt",
              "acknowledgment",
            ),
          )}
        >
          <p className="text-sm font-semibold text-fg-2">
            The signed JSON you carry between nodes. Build evidence from the other node&apos;s
            preflight, approve it on the active node, accept the receipt on the standby, then
            acknowledge back on the active node.
          </p>
          <JsonBox
            label="Paste JSON from the other node (evidence / receipt / acknowledgment)"
            value={transfer}
            onChange={editField(
              setTransfer,
              "admission",
              "transfer",
              "evidence",
              "receipt",
              "acknowledgment",
            )}
            errors={fieldErrorsFor(
              "admission",
              "transfer",
              "evidence",
              "receipt",
              "acknowledgment",
            )}
          />
          <div className="flex flex-wrap gap-2">
            {(
              [
                ["build-evidence", "Build evidence", "Evidence built — check it has no blocking issues, then re-save configuration with its plan digest."],
                ["approve", "Approve admission (primary)", "Admission approved — carry the signed receipt to the standby."],
                ["accept", "Accept admission (standby)", "Admission accepted — carry the signed acknowledgment back to the active node."],
                ["acknowledge", "Acknowledge (primary)", "Admission acknowledged. Restart Homeio on both nodes, then run the first sync."],
              ] as const
            ).map(([action, label, doneText]) => (
              <button
                key={action}
                type="button"
                className={BTN_SECONDARY}
                disabled={busy || !transfer.trim() || setupAction.isPending}
                onClick={() =>
                  void run(async () => {
                    show(
                      await setupAction.mutateAsync({
                        url: "/api/v1/settings/ha/admission",
                        body: { action, ...parseTransfer() },
                      }),
                    );
                  }, doneText, "admission")
                }
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              className={BTN_SECONDARY}
              disabled={busy || setupAction.isPending}
              onClick={() => setConfirm("discard-pending")}
            >
              Discard pending checkpoint
            </button>
          </div>
          {!transfer.trim() ? (
            <p className="text-xs font-semibold text-fg-2">
              Paste the JSON from the other node to enable these actions.
            </p>
          ) : null}
          {output ? (
            <div className="motion-safe:animate-homeio-in">
              <JsonBox label="Result — carry this JSON to the other node" value={output} readOnly />
            </div>
          ) : null}
        </Advanced>
      </StepCard>

      {/* Expert only — happy path never needs manual configuration. */}
      <Advanced title="Expert — manual configuration (not needed for normal setup)">
        <p className="text-sm font-semibold text-fg-2">
          Normal setup fills this in automatically when you approve. Only use this to repair or
          inspect a setup by hand.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label="Peer LAN/Tailscale address"
            value={peerHost}
            onChange={editField(setPeerHost, "config", "peerEndpoint", "peerHost")}
            placeholder="192.168.1.11"
            errors={fieldErrorsFor("config", "peerEndpoint", "peerHost")}
          />
          <TextField
            label="Peer port"
            value={peerPort}
            onChange={editField(setPeerPort, "config", "peerEndpoint", "peerPort")}
            inputMode="numeric"
            errors={fieldErrorsFor("config", "peerEndpoint", "peerPort")}
          />
          <TextField
            label="This node's LAN/Tailscale address"
            value={localHost}
            onChange={editField(setLocalHost, "config", "localEndpoint", "localHost", "host")}
            placeholder="192.168.1.10"
            errors={fieldErrorsFor("config", "localEndpoint", "localHost", "host")}
          />
          <TextField
            label="This node's port"
            value={localPort}
            onChange={editField(setLocalPort, "config", "localEndpoint", "localPort", "port")}
            inputMode="numeric"
            errors={fieldErrorsFor("config", "localEndpoint", "localPort", "port")}
          />
          <TextField
            label="Peer node ID"
            value={peerNodeId}
            onChange={editField(
              setPeerNodeId,
              ["config", "admission", "preflight"],
              "peerNodeId",
            )}
            hint="Shown in Cluster details on the other node."
            errors={fieldErrorsFor(["config", "admission", "preflight"], "peerNodeId")}
          />
          <TextField
            label="Files root on this node"
            value={filesRoot}
            onChange={editField(setFilesRoot, "config", "filesRoot")}
            placeholder="/srv/homeio/files"
            errors={fieldErrorsFor("config", "filesRoot")}
          />
          <TextField
            label="Staging root on this node"
            value={stagingRoot}
            onChange={editField(setStagingRoot, "config", "stagingRoot")}
            placeholder="/srv/homeio/ha-staging"
            hint="Where incoming checkpoints land before they are verified."
            errors={fieldErrorsFor("config", "stagingRoot")}
          />
        </div>
        <Advanced
          title="Advanced — plan digest"
          openWhen={Boolean(
            fieldErrorsFor(["config", "admission", "preflight"], "planDigest"),
          )}
        >
          <TextField
            label="Plan digest (from approved preflight)"
            value={planDigest}
            onChange={editField(
              setPlanDigest,
              ["config", "admission", "preflight"],
              "planDigest",
            )}
            hint="Start with all zeros, then re-save with the digest from the approved evidence so both nodes agree on exactly what replicates."
            errors={fieldErrorsFor(["config", "admission", "preflight"], "planDigest")}
          />
        </Advanced>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={BTN_PRIMARY}
            disabled={busy || !status.enabled || setupAction.isPending}
            onClick={() =>
              runSetup(
                {
                  url: "/api/v1/settings/ha/config",
                  body: {
                    peerEndpoint: { host: peerHost, port: Number(peerPort) },
                    localEndpoint: { host: localHost, port: Number(localPort) },
                    peerNodeId,
                    filesRoot,
                    stagingRoot,
                    planDigest,
                  },
                },
                "Configuration saved on this node. Save the mirror image on the other node too.",
              )
            }
          >
            {setupAction.isPending ? <Spinner /> : null}
            Save configuration
          </button>
          {configured ? (
            <Chip tone="ok">Configuration saved</Chip>
          ) : status.enabled ? (
            <span className="text-xs font-semibold text-fg-2">
              Nothing saved yet — sync stays off until this is done on both nodes.
            </span>
          ) : null}
        </div>
        {configSaveNotice ? (
          <Notice tone={configSaveNotice.restartRequired ? "bad" : "info"}>
            <strong>
              {configSaveNotice.restartRequired
                ? "Restart required before Approve. "
                : "No restart needed. "}
            </strong>
            {configSaveNotice.message}
          </Notice>
        ) : null}
      </Advanced>

      {/* Step 3 — sync & failover */}
      <StepCard index={2} state={states[2]}>
        <p className="text-sm font-semibold text-fg-2">
          Failover is manual and signed: the active node quiesces, sends a final verified
          checkpoint, and only then hands over. A missing heartbeat never promotes a standby —
          automatic failover stays off until safe fencing or quorum exists.
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={BTN_SECONDARY}
            disabled={busy || operationsDisabled || syncNow.isPending}
            onClick={() =>
              void run(() => syncNow.mutateAsync(), "Sync finished — the standby holds a verified checkpoint.", "sync")
            }
          >
            {syncNow.isPending ? <Spinner /> : null}
            {syncNow.isPending ? "Syncing…" : "Sync now"}
          </button>
          <button
            type="button"
            className={BTN_SECONDARY}
            disabled={busy || operationsDisabled || switchover.isPending}
            onClick={() => setConfirm("switchover")}
          >
            {switchover.isPending ? <Spinner /> : null}
            {switchover.isPending ? "Handing over…" : "Fail over…"}
          </button>
          <button
            type="button"
            className={BTN_SECONDARY}
            disabled={busy || operationsDisabled || switchover.isPending}
            onClick={() => setConfirm("failback")}
          >
            Fail back…
          </button>
          <button
            type="button"
            className={BTN_SECONDARY}
            disabled={refreshing}
            onClick={onRefresh}
          >
            {refreshing ? <Spinner /> : null}
            Refresh
          </button>
        </div>
        {operationsBlocked ? (
          <p className="text-xs font-semibold text-fg-2">{operationsBlocked}</p>
        ) : (
          <p className="text-xs font-semibold text-fg-2">
            Ready. Sync any time; fail over only when you mean it — it interrupts protected apps
            briefly and quarantines this node until reverse replication completes.
          </p>
        )}
      </StepCard>

      {status.enabled ? (
        <section aria-label="Leave or reset HA" className={cn(CARD, "flex min-w-0 flex-col gap-3 motion-safe:animate-homeio-in")}>
          <h3 className="text-base font-extrabold text-fg">Leave / reset</h3>
          <p className="text-sm font-semibold text-fg-2">
            Pressed join on both nodes, or want out? Leave here — one flow, password confirm,
            and your app data is never deleted. If both nodes think they are active, keep one,
            reset the other, then rejoin with IP + join code.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={BTN_SECONDARY} disabled={busy} onClick={() => setConfirm("leave")}>
              Leave / reset this node
            </button>
            {status.role === "primary" && (enrollment === "issued" || enrollment === "pending") ? (
              <button
                type="button"
                className={BTN_SECONDARY}
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const result = await cancelPending.mutateAsync();
                    if (!result.cancelled) throw new Error(result.reason ?? "Nothing to cancel.");
                    setIssuedCode(null);
                  }, "Pending peer / invitation cancelled.", "cancel-pending")
                }
              >
                Cancel pending peer
              </button>
            ) : null}
            {status.role === "primary" && otherMember ? (
              <button type="button" className={BTN_SECONDARY} disabled={busy} onClick={() => setConfirm("remove-member")}>
                Remove other member
              </button>
            ) : null}
            <button
              type="button"
              className={BTN_SECONDARY}
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const logs = await apiJson("/api/v1/settings/ha/logs").catch(() => null);
                  const diagnostics = {
                    exportedAt: new Date().toISOString(),
                    role: status.role,
                    reason: status.reason,
                    generation: status.generation,
                    members: status.members.length,
                    nodeId: status.nodeId,
                    primaryNodeId: status.primaryNodeId,
                    clusterId: status.clusterId,
                    operation: status.operation,
                    enrollment: status.enrollment?.status ?? "none",
                    configured,
                    hardware: hardware.data ?? null,
                    logs,
                  };
                  const blob = new Blob([JSON.stringify(diagnostics, null, 2)], { type: "application/json" });
                  const url = URL.createObjectURL(blob);
                  const link = document.createElement("a");
                  link.href = url;
                  link.download = "homeio-ha-diagnostics.json";
                  link.click();
                  URL.revokeObjectURL(url);
                }, "Diagnostics exported (no secrets, codes or file paths).", "diagnostics")
              }
            >
              Export diagnostics
            </button>
          </div>
          {status.role === "primary" && status.members.length > 1 ? (
            <p className="text-xs font-semibold text-fg-2">
              This node is the active writer with another member: fail over first or remove the
              other member, then dissolve. Automatic failover stays off until fencing/quorum exists.
            </p>
          ) : null}
        </section>
      ) : null}

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        {confirm ? (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{CONFIRMS[confirm].title}</AlertDialogTitle>
              <AlertDialogDescription>{CONFIRMS[confirm].body}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={confirmRun}>{CONFIRMS[confirm].action}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>
    </>
  );
}

/** Plain-language labels for audit codes; raw codes stay available as titles. */
const LOG_CODE_TEXT: Record<HaAuditLogEntry["code"], string> = {
  pairing: "Pairing (join code)",
  preflight: "Precheck",
  admission: "Admission",
  membership: "Cluster membership",
  connection: "Peer connection",
  replication: "Sync (replication)",
  capacity: "Capacity check",
  isolation: "Isolation (quarantine)",
  handoff: "Failover handoff",
  activation: "Activation",
  ingress: "Ingress (tunnel)",
  recovery: "Recovery",
};

const LOG_REASON_TEXT: Record<NonNullable<HaAuditLogEntry["reason"]>, string> = {
  identity: "node identity did not match",
  generation: "cluster generation moved on",
  incompatible: "nodes are not compatible",
  capacity: "not enough space or capacity",
  unreachable: "the other node was unreachable",
  timeout: "timed out",
  integrity: "integrity check failed",
  interrupted: "interrupted before it finished",
  ownership: "ownership could not be verified",
  unsupported: "not supported on this node",
  io: "storage read/write problem",
  busy: "another HA operation was running",
  stale: "the information was stale",
  cancelled: "cancelled",
};

export function describeHaLogEntry(entry: HaAuditLogEntry): string {
  const base = LOG_CODE_TEXT[entry.code] ?? entry.code;
  const result =
    entry.result === "succeeded"
      ? "finished"
      : entry.result === "started"
        ? "started"
        : entry.result;
  const reason = entry.reason ? ` — ${LOG_REASON_TEXT[entry.reason] ?? entry.reason}` : "";
  return `${base} ${result}${reason}`;
}

export type HaLogFilter = "all" | "sync" | "failover" | "admission" | "problems";

export function filterHaLogEntries(
  events: HaAuditLogEntry[],
  filter: HaLogFilter,
  search: string,
): HaAuditLogEntry[] {
  const needle = search.trim().toLowerCase();
  return events.filter((entry) => {
    if (filter === "sync" && entry.code !== "replication") return false;
    if (
      filter === "failover" &&
      !["handoff", "isolation", "activation", "recovery"].includes(entry.code)
    )
      return false;
    if (
      filter === "admission" &&
      !["pairing", "preflight", "admission", "membership"].includes(entry.code)
    )
      return false;
    if (filter === "problems" && !["blocked", "failed"].includes(entry.result)) return false;
    if (!needle) return true;
    const haystack = [
      describeHaLogEntry(entry),
      entry.code,
      entry.result,
      entry.reason ?? "",
      entry.peerId ?? "",
      entry.generation ? `generation ${entry.generation}` : "",
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  });
}

function logResultTone(result: HaAuditLogEntry["result"]): Tone {
  if (result === "succeeded") return "ok";
  if (result === "started") return "info";
  if (result === "cancelled") return "off";
  return "bad";
}

function formatLogBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Logs menu: the bounded HA audit ring in plain language. Entries are
 * sanitized by construction (strict audit schema + API whitelist) — this
 * view only ever renders the whitelisted fields, never raw errors or paths.
 */
function HaLogs() {
  const [filter, setFilter] = useState<HaLogFilter>("all");
  const [search, setSearch] = useState("");
  const query = useQuery({
    queryKey: ["settings", "ha", "logs"] as const,
    queryFn: () => apiJson<HaAuditLog>("/api/v1/settings/ha/logs"),
    refetchInterval: 10_000,
  });
  const events = query.data?.events ?? [];
  const visible = filterHaLogEntries(events, filter, search);
  const filters: { id: HaLogFilter; label: string }[] = [
    { id: "all", label: "All" },
    { id: "sync", label: "Sync" },
    { id: "failover", label: "Failover" },
    { id: "admission", label: "Setup" },
    { id: "problems", label: "Problems" },
  ];
  return (
    <section aria-label="High availability logs" className={cn(CARD, "motion-safe:animate-homeio-in")}>
      <div className="flex flex-wrap items-center gap-2.5">
        <h3 className="min-w-0 flex-1 text-base font-extrabold">Logs</h3>
        <Chip tone="off">{events.length} events</Chip>
        <button
          type="button"
          className={BTN_SECONDARY}
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Refresh
        </button>
      </div>
      <p className="mt-2 text-sm font-semibold text-fg-2">
        Recent HA activity on this node — setup, sync, failover and problems, newest first. Only
        the last 128 events are kept.
      </p>
      <div className="mt-3 flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter logs">
          {filters.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={filter === item.id}
              onClick={() => setFilter(item.id)}
              className={cn(
                "rounded-full px-3 py-1.5 text-xs font-extrabold transition-colors duration-200 motion-reduce:transition-none",
                filter === item.id
                  ? "bg-accent-fill text-white"
                  : "bg-surface-2 text-fg-2 hover:text-fg",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search logs…"
          aria-label="Search logs"
          className={cn(FIELD, "min-w-0 flex-1")}
        />
      </div>
      {query.data?.notice ? (
        <div className="mt-4">
          <Notice>{query.data.notice}</Notice>
        </div>
      ) : null}
      {query.isPending ? (
        <p role="status" className="mt-4 text-sm font-bold text-fg-2">
          Loading logs…
        </p>
      ) : query.isError ? (
        <div className="mt-4">
          <Notice tone="bad">Could not read the HA log. Nothing has been changed — try Refresh.</Notice>
        </div>
      ) : visible.length === 0 ? (
        <p className="mt-4 rounded-2xl bg-bg px-4 py-3 text-sm font-semibold text-fg-2">
          {events.length === 0
            ? "No HA events yet. Create or join a cluster and activity will appear here."
            : "No log entries match this filter."}
        </p>
      ) : (
        <ol className="mt-3 flex min-w-0 flex-col divide-y divide-line">
          {visible.map((entry) => {
            const when = new Date(entry.timestampMs);
            const whenText = Number.isNaN(when.getTime())
              ? ""
              : when.toLocaleString([], {
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                });
            const detail = [
              entry.generation ? `generation ${entry.generation}` : null,
              entry.bytes !== undefined ? formatLogBytes(entry.bytes) : null,
              entry.durationMs !== undefined
                ? `${(entry.durationMs / 1000).toFixed(1)}s`
                : null,
              entry.peerId ? `peer ${entry.peerId.slice(0, 8)}` : null,
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <li
                key={entry.sequence}
                className="flex min-w-0 flex-col items-start gap-x-3 gap-y-1 py-2.5 motion-safe:animate-homeio-in sm:flex-row sm:flex-wrap sm:items-center"
              >
                <span className="shrink-0 text-xs font-bold text-fg-2 tabular-nums">{whenText}</span>
                <span className="min-w-0 flex-1 text-sm font-bold" title={entry.code}>
                  {describeHaLogEntry(entry)}
                  {detail ? (
                    <span className="block text-xs font-semibold text-fg-2">{detail}</span>
                  ) : null}
                </span>
                <Chip tone={logResultTone(entry.result)}>{entry.result}</Chip>
              </li>
            );
          })}
        </ol>
      )}
      {query.data && query.data.lost > 0 ? (
        <p className="mt-3 text-xs font-semibold text-fg-2">
          {query.data.lost} older event{query.data.lost === 1 ? "" : "s"} rotated out of the log.
        </p>
      ) : null}
    </section>
  );
}

export function HaSection() {
  const query = useQuery({
    queryKey: queryKeys.haStatus,
    queryFn: () => apiJson<HaStatus>("/api/v1/settings/ha"),
    refetchInterval: (query) => query.state.data?.enrollment?.status === "issued" ? 3_000 : 10_000,
  });
  const status = query.data;
  const configQuery = useQuery({
    queryKey: CONFIG_QUERY_KEY,
    queryFn: () =>
      apiJson<{ config: unknown; defaults: HaSetupDefaults }>("/api/v1/settings/ha/config"),
    enabled: Boolean(status?.enabled),
  });
  const configured = Boolean(configQuery.data?.config);

  if (query.isPending) {
    return (
      <div aria-label="Loading high availability status" className="flex flex-col gap-3.5">
        <div className="h-[168px] rounded-[26px] bg-surface shadow-[var(--shadow-hairline)] motion-safe:animate-pulse" />
        <div className="grid grid-cols-3 gap-2">
          {[0, 1, 2, 3].map((index) => (
            <div
              key={index}
              className="h-[74px] rounded-[20px] bg-surface shadow-[var(--shadow-hairline)] motion-safe:animate-pulse"
              style={{ animationDelay: `${index * 90}ms` }}
            />
          ))}
        </div>
        <p role="status" className="text-sm font-bold text-fg-2">
          Loading high availability status…
        </p>
      </div>
    );
  }
  if (!status) {
    return (
      <div className="flex flex-col items-start gap-3 motion-safe:animate-homeio-in">
        <Notice tone="bad">
          Could not read HA status. Nothing has been changed — check Homeio is running, then try
          again.
        </Notice>
        <button type="button" className={BTN_SECONDARY} onClick={() => void query.refetch()}>
          Try again
        </button>
      </div>
    );
  }

  const health = healthLabel(status);
  const checkedAt = new Date(status.checkedAt);
  const checkedText = Number.isNaN(checkedAt.getTime())
    ? status.checkedAt
    : checkedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

  return (
    <div className="flex min-w-0 flex-col gap-3.5">
      <Hero
        label="High availability"
        icon="auto-heal"
        title={status.enabled ? roleLabel(status) : "Single node"}
        sub={
          status.enabled &&
          status.role === "standalone" &&
          status.enrollment &&
          status.enrollment.status !== "none"
            ? "Enrollment is already in progress on this node. Finish precheck and admission below — do not create or join again."
            : status.enabled && status.role === "standalone"
              ? "This node is not in a cluster yet. Create one here, or join the cluster your other node started."
              : (REASON_TEXT[status.reason] ?? status.reason)
        }
        chips={[
          { text: roleLabel(status), tone: roleTone(status) },
          { text: health.text, tone: health.tone },
          status.operation
            ? {
                text: `${status.operation.kind === "failback" ? "Failing back" : "Failing over"} · ${status.operation.stage}`,
                tone: "warn" as Tone,
              }
            : { text: "Manual failover", tone: "info" as Tone },
        ]}
        stats={[
          { label: "Members", value: String(status.members.length || 1) },
          {
            label: "Generation",
            value: status.generation === null ? "—" : String(status.generation),
          },
        ]}
      />
      <section aria-label="Cluster details" className={cn(CARD, "py-3 motion-safe:animate-homeio-in")}>
        <div className="grid gap-x-8 sm:grid-cols-2">
          <Row label="Role" value={status.role} />
          <Row
            label="Operation"
            value={
              status.operation ? `${status.operation.kind} · ${status.operation.stage}` : "None running"
            }
          />
          <Row label="This node" value={status.nodeId ?? "—"} />
          <Row label="Active node" value={status.primaryNodeId ?? "—"} />
          <Row label="Cluster" value={status.clusterId ?? "—"} />
          {status.enrollment && status.enrollment.status !== "none" ? (
            <Row label="Enrollment" value={ENROLLMENT_TEXT[status.enrollment.status]} />
          ) : null}
          {/* The status contract carries no last-sync timestamp yet; say so
              rather than dressing the status-check time up as one. */}
          <Row label="Last sync" value="Not reported by this build" />
          <Row label="Automatic failover" value="Off — needs fencing or quorum" />
          <Row label="Status checked" value={checkedText} />
        </div>
        {status.members.length > 0 ? (
          <div className="flex flex-wrap gap-2 py-2">
            {status.members.map((member) => (
              <Chip
                key={member}
                tone={
                  member === status.primaryNodeId
                    ? "ok"
                    : member === status.nodeId
                      ? "info"
                      : "off"
                }
              >
                {member === status.nodeId ? "This node" : member.slice(0, 8)}
                {member === status.primaryNodeId ? " · active" : ""}
              </Chip>
            ))}
          </div>
        ) : null}
      </section>
      <HaWorkspace
        status={status}
        configured={configured}
        savedConfig={(configQuery.data?.config as Record<string, unknown> | null) ?? null}
        defaults={configQuery.data?.defaults ?? null}
        refreshing={query.isFetching}
        onRefresh={() => void query.refetch()}
      />
      <HaLogs />
    </div>
  );
}
