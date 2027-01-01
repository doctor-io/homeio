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
  HaCopyProgress,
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
 * Settings → Backup computer. Three plain steps: create or join, approve,
 * then copy the latest data or switch computers. Expert details stay
 * behind disclosures; nothing is hidden, it is just not read first.
 */

/**
 * The join code already carries the main computer's address (the server
 * re-validates the whole code and pins the computer's identity before
 * trusting it), so pasting a code can fill the IP box in instead of
 * making the person type the same address twice. Hint only: a typed
 * address always wins, and a malformed code fills nothing.
 */
export function joinCodeEndpointHost(code: string): string | null {
  const prefix = "homeio-ha-v1.";
  const value = code.trim();
  if (!value.startsWith(prefix)) return null;
  try {
    const base64 = value.slice(prefix.length)
      .replaceAll("-", "+").replaceAll("_", "/");
    const parsed: unknown = JSON.parse(atob(base64));
    const host = (parsed as { endpoint?: { host?: unknown } })?.endpoint?.host;
    return typeof host === "string" && /^[A-Za-z0-9.:-]+$/.test(host)
      ? host : null;
  } catch {
    return null;
  }
}

const REASON_TEXT: Record<string, string> = {
  standalone: "Only this computer. Backup computer is off.",
  "primary-verified": "This is the main computer. Apps can change data here.",
  standby: "This is the backup computer. Apps stay stopped here until you switch to it.",
  quarantined:
    "This computer is paused for safety after switching. Copy the latest data back to it before it can be used again.",
  "ownership-required":
    "Homeio could not check which computer is main, so apps cannot change data here. Check the other computer is reachable, then refresh.",
  "operation-in-progress":
    "Switching computers is running or was interrupted. Apps cannot change data until it finishes. Do not delete any backup-computer records.",
  "enrollment-mismatch":
    "Two joining records disagree, so apps cannot change data here. Do not delete either record.",
  "missing-or-invalid":
    "Backup-computer records are missing or unreadable, so apps cannot change data here. Check HOMEIO_HA_STATE_DIR points at this computer's private folder.",
  "not-configured":
    "Backup computer is on, but HOMEIO_HA_STATE_DIR is not set to a private folder on this computer. Set it and restart Homeio.",
};

/** Joining progress, in plain language. Display only, no secrets. */
const ENROLLMENT_TEXT: Record<Exclude<HaEnrollmentStatus["status"], "none">, string> = {
  unavailable: "Could not be read — refresh before trying again",
  issued: "Waiting for the backup computer to join",
  pending: "Backup computer joined — approval needed",
  prepared: "Joining prepared",
  claiming: "Joining not confirmed — check the main computer",
  claimed: "Joined — waiting for approval",
  "admission-received": "Approval received",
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
  | "interval"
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
  localHost: "This computer's LAN/Tailscale address",
  localPort: "This computer's port",
  peerEndpoint: "Other computer address and port",
  localEndpoint: "This computer address and port",
  peerNodeId: "Other computer ID",
  planDigest: "Expert plan code",
  filesRoot: "Files folder on this computer",
  stagingRoot: "Temporary copy folder on this computer",
  code: "Join code",
  joinCode: "Join code",
  autoSetup: "Automatic setup permission",
  transfer: "Pasted text from the other computer",
  evidence: "Pasted text from the other computer",
  receipt: "Pasted text from the other computer",
  acknowledgment: "Pasted text from the other computer",
  cpu: "CPU cores",
  ram: "Memory (RAM)",
  storage: "Free storage",
  inodes: "Free file slots",
  arch: "CPU architecture",
  platform: "Operating system",
  docker: "Docker engine",
  filesystem: "Filesystem",
};

function haFieldLabel(context: HaFieldErrorContext, field: string): string {
  // A few names mean different inputs depending on the action that flagged them.
  if (field === "host") {
    return context === "config"
      ? "This computer's LAN/Tailscale address"
      : "This computer's LAN/Tailscale address";
  }
  if (field === "peerHost") {
    return context === "setup-auto"
      ? "Backup computer's IP address"
      : context === "config"
        ? "Other computer LAN/Tailscale address"
        : "Main computer's IP address";
  }
  if (field === "peerPort") {
    return context === "setup-auto" ? "Backup computer port" : "Other computer port";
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
  if (!status.enabled) return "Backup computer off";
  switch (status.role) {
    case "primary":
      return "Main computer";
    case "standby":
      return "Backup computer";
    case "quarantined":
      return "Paused for safety";
    case "standalone":
      return "Not paired yet";
    default:
      return "Needs attention";
  }
}

function healthLabel(status: HaStatus): { text: string; tone: Tone } {
  if (!status.enabled) return { text: "Single computer", tone: "off" };
  if (status.sharedWrites) return { text: "Ready · apps can change data", tone: "ok" };
  if (status.role === "standby") return { text: "Backup · apps stay off", tone: "info" };
  if (status.role === "standalone") return { text: "Waiting to pair", tone: "warn" };
  return { text: "Paused · apps cannot change data", tone: "bad" };
}

type StepState = "done" | "current" | "waiting" | "blocked";

const STEPS = [
  { title: "Create or join", hint: "Start here, or join the main computer with its code" },
  { title: "Approve", hint: "One click — checks and setup run automatically" },
  { title: "Copy & switch", hint: "Copy the latest data, or switch computers by hand" },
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

const STAGE_TEXT: Record<string, string> = {
  prepared: "Getting ready",
  isolated: "Apps paused",
  checkpointed: "Latest data copied",
  committed: "Finishing",
};

/** Progress while switching runs; the backend reports stages, not percentages. */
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
        {stage ? <Chip tone="info">{STAGE_TEXT[stage] ?? stage}</Chip> : null}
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
              {STAGE_TEXT[name] ?? name}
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
      aria-label="Backup computer setup progress"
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
      <p className="text-sm font-bold text-fg-2">Waiting for the backup computer to connect.</p>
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
    title: "Switch to the backup computer?",
    body: "Apps on this computer pause. Homeio copies the latest data to the backup computer and checks it. Only then does the backup computer become the main computer. Expect a short interruption. This computer is then paused for safety until the latest data is copied back to it. You'll need your password again.",
    action: "Switch now",
  },
  failback: {
    title: "Switch back to the other computer?",
    body: "Apps on this computer pause. Homeio copies the latest data to the other computer and checks it. Only then does the other computer become the main computer again. Older data never replaces newer data. Expect a short interruption. This computer is then paused for safety until the latest data is copied back to it. You'll need your password again.",
    action: "Switch back now",
  },
  leave: {
    title: "Leave the pair / reset this computer?",
    body: "This computer leaves the pair and can join again with an IP address and join code. Your app data, files and database are NOT deleted. Only the pairing records on this computer are put aside. If both computers think they are main, keep one, reset the other here, then join again. You'll need your password again.",
    action: "Leave / reset this computer",
  },
  "remove-member": {
    title: "Remove the other computer?",
    body: "The other computer is removed from the pair. It can no longer receive copied data or become the main computer. Its data is not deleted. It should also leave / reset before joining again. You'll need your password again.",
    action: "Remove other computer",
  },
  "discard-pending": {
    title: "Discard the unfinished saved copy?",
    body: "The unfinished saved copy on this computer is thrown away so copying can start again. Finished saved copies and live data are not touched. You'll need your password again.",
    action: "Discard unfinished saved copy",
  },
};

type HaSetupDefaults = {
  localHost: string;
  /** False when localHost is the pinned HOMEIO_HA_LISTEN_HOST: that
   * address is authoritative and saved/stale values must not replace it. */
  localHostAutoDetected?: boolean;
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
    return <p className="text-xs font-semibold text-fg-2">Checking this computer is strong enough…</p>;
  }
  if (!hardware || !Array.isArray(hardware.items)) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-2xl bg-bg px-4 py-3" aria-label="Computer check">
      <p className="text-sm font-extrabold text-fg">
        Computer check: {hardware.ok ? "this computer can join" : "too weak — joining is blocked"}
      </p>
      {hardware.items.map((item) => (
        <p key={item.id} className="text-xs font-semibold text-fg-2">
          {item.ok ? "✓" : "✗"} {item.label}: needs {item.required}; this computer has {item.actual}.
          {!item.ok && item.fix ? ` ${item.fix}` : ""}
        </p>
      ))}
    </div>
  );
}



/** Live copy progress: real counters only. Unknown total = indeterminate
 * bar + honest counts, never an invented percent. */
export function formatHaBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = units[0];
  for (let i = 1; i < units.length && value >= 1024; i++) {
    value /= 1024; unit = units[i];
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${unit}`;
}
export function formatHaEta(seconds: number | null): string | null {
  if (seconds === null) return null;
  if (seconds <= 0) return "finishing";
  if (seconds < 60) return `about ${seconds}s left`;
  const minutes = Math.ceil(seconds / 60);
  return minutes < 60 ? `about ${minutes} min left`
    : `about ${Math.floor(minutes / 60)}h ${minutes % 60}m left`;
}
const COPY_STAGES = [
  { id: "preparing", label: "Preparing" },
  { id: "copying", label: "Copying" },
  { id: "checking", label: "Checking / applying" },
  { id: "done", label: "Done" },
] as const;

export function HaCopyProgressCard({ progress, peerProgress, role }: {
  progress?: HaCopyProgress;
  peerProgress?: HaCopyProgress | null;
  role: HaStatus["role"];
}) {
  const shown = progress && progress.stage !== "idle" ? progress : null;
  const peerShown = peerProgress && peerProgress.stage !== "idle"
    ? peerProgress : null;
  if (!shown && !peerShown) return null;
  const main = shown ?? peerShown!;
  const stageIndex = main.stage === "failed" ? -1
    : COPY_STAGES.findIndex((stage) => stage.id === main.stage);
  const eta = formatHaEta(main.etaSeconds);
  const line = (label: string, value: HaCopyProgress | null | undefined) => {
    if (!value || value.stage === "idle") {
      return `${label}: not copying right now`;
    }
    const stage = value.stage === "failed" ? "stopped"
      : COPY_STAGES.find((item) => item.id === value.stage)?.label ?? value.stage;
    const percent = value.percent !== null ? ` · ${value.percent}%` : "";
    return `${label}: ${stage}${value.direction ? value.direction === "receiving" ? " (receiving)" : " (sending)" : ""}${percent}` +
      (value.currentLabel ? ` · ${value.currentLabel}` : "");
  };
  return (
    <section aria-label="Copy progress" data-testid="ha-copy-progress"
      className="flex min-w-0 flex-col gap-2.5 rounded-2xl bg-bg px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-extrabold text-fg">
          {main.stage === "done" ? "Copy finished"
            : main.stage === "failed" ? "Copy stopped"
            : main.direction === "receiving"
              ? "Receiving the latest data…" : "Copying the latest data…"}
        </p>
        <p className="text-sm font-extrabold text-fg" aria-label="Copy percent">
          {main.stage === "failed" ? "Stopped"
            : main.percent !== null ? `${main.percent}%`
            : main.currentLabel ? "Preparing…" : "Working…"}
        </p>
      </div>
      <div role="progressbar" aria-label="Copy progress"
        aria-valuemin={0} aria-valuemax={100}
        {...(main.percent !== null ? { "aria-valuenow": main.percent } : {})}
        className="h-2.5 w-full overflow-hidden rounded-full bg-line">
        <div className={cn(
          "h-full rounded-full bg-accent-fill transition-[width] duration-500",
          main.percent === null && main.active &&
            "w-1/3 motion-safe:animate-pulse",
          main.stage === "failed" && "bg-danger-ink",
        )} style={main.percent !== null ? { width: `${main.percent}%` } : undefined} />
      </div>
      <ol className="flex flex-wrap gap-x-3 gap-y-1" aria-label="Copy stages">
        {COPY_STAGES.map((stage, index) => (
          <li key={stage.id} className={cn(
            "text-xs font-bold",
            main.stage !== "failed" && index <= stageIndex
              ? "text-fg" : "text-fg-2",
          )}>
            {main.stage !== "failed" && index < stageIndex ? "✓ " : ""}{stage.label}
          </li>
        ))}
        {main.stage === "failed" ? (
          <li className="text-xs font-bold text-danger-ink">Stopped — see the message below</li>
        ) : null}
      </ol>
      <p className="text-xs font-semibold text-fg-2">
        {formatHaBytes(main.bytesTransferred)}
        {main.bytesTotal !== null ? ` of ${formatHaBytes(main.bytesTotal)}` : " copied so far (total not known yet)"}
        {main.filesTransferred !== null
          ? ` · ${main.filesTransferred.toLocaleString()}${main.filesTotal !== null ? ` of ${main.filesTotal.toLocaleString()}` : ""} files`
          : ""}
        {main.speedBytesPerSecond !== null && main.active
          ? ` · ${formatHaBytes(main.speedBytesPerSecond)}/s` : ""}
        {eta && main.active ? ` · ${eta}` : ""}
        {main.currentLabel ? ` · now: ${main.currentLabel}` : ""}
      </p>
      <p className="text-xs font-semibold text-fg-2">
        {line(role === "primary" ? "Main computer (this one)" : "This computer", shown)}
        {" · "}
        {line("Other computer", peerShown)}
      </p>
      {main.message && !main.active ? (
        <p className="text-xs font-bold text-fg">{main.message}</p>
      ) : null}
    </section>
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
  const fieldText = fieldGroups.map((g) => `${g.summary} ${g.fields.map((f) => `${haFieldLabel(g.context, f.field)}: ${f.message}`).join(" ")} Fix the highlighted boxes, then try again.`).join(" ");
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
  const [customInterval, setCustomInterval] = useState("");
  const [customIntervalError, setCustomIntervalError] = useState<string | null>(null);
  /**
   * Field errors, grouped by the action that produced them. A group is
   * preserved across other actions (starting, failing or succeeding): it
   * clears only when its flagged input is edited, or when that same action
   * later succeeds. A fresh failure of the same action replaces its group.
   */
  const [fieldErrorGroups, setFieldErrorGroups] = useState<HaFieldErrorGroup[]>([]);
  const lastProgressToast = useRef<string | null>(null);
  const lastRoleGeneration = useRef<string | null>(null);
  useEffect(() => {
    const key = `${status.role}:${status.generation ?? ""}:${status.lastCopyAtMs ?? ""}`;
    if (lastRoleGeneration.current === key) return;
    const first = lastRoleGeneration.current === null;
    lastRoleGeneration.current = key;
    if (first) return;
    // A copy/switch can install, update or remove apps and settings on
    // this computer without any local action: refresh those views so
    // "Your apps" never keeps showing the pre-copy registry.
    void queryClient.invalidateQueries({ queryKey: queryKeys.installedApps });
    void queryClient.invalidateQueries({ queryKey: queryKeys.storeCatalog });
  }, [status.role, status.generation, status.lastCopyAtMs, queryClient]);
  useEffect(() => {
    const progress = status.copyProgress;
    if (!progress || progress.active || !progress.message) return;
    if (progress.stage !== "done" && progress.stage !== "failed") return;
    const key = `${progress.stage}:${progress.updatedAtMs}`;
    if (lastProgressToast.current === key) return;
    // Only toast a finish we watched happen (started after page load),
    // not a stale result from before this page opened.
    if (Date.now() - progress.updatedAtMs > 15_000) {
      lastProgressToast.current = key;
      return;
    }
    lastProgressToast.current = key;
    if (progress.stage === "done") setActionDone(progress.message);
    else setActionError(progress.message);
  }, [status.copyProgress]);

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
    // This computer's own address: the pinned HOMEIO_HA_LISTEN_HOST
    // (defaults, not auto-detected) always wins over a saved value, and
    // a saved "own" address equal to the peer's address is a stale/swap
    // record that must never be shown as this computer. Either mistake
    // pre-fills the other computer's IP as this computer's own.
    const pinnedOwnHost = defaults && defaults.localHostAutoDetected === false
      ? defaults.localHost
      : null;
    const savedOwnHost = local?.host && local.host !== peer?.host ? local.host : null;
    const ownHost = pinnedOwnHost ?? savedOwnHost;
    if (ownHost) { setLocalHost(ownHost); setHost(ownHost); }
    if (local?.port) { setLocalPort(String(local.port)); setPort(String(local.port)); }
    if (typeof savedConfig.peerNodeId === "string") setPeerNodeId(savedConfig.peerNodeId);
    const roots = savedConfig.sourceRoots as Record<string, string> | undefined;
    if (roots?.files) setFilesRoot(roots.files);
    const staging = savedConfig.stagingRoots as Record<string, string> | undefined;
    if (staging?.files) setStagingRoot(staging.files.replace(/\/files$/, ""));
    if (typeof savedConfig.planDigest === "string") setPlanDigest(savedConfig.planDigest);
  }, [savedConfig, defaults]);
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
  // Joining this computer's own address can never work; say so before
  // the claim is sent (the server refuses it too).
  const peerIpIsOwnAddress = Boolean(
    peerIp.trim() && defaults?.localHost && peerIp.trim() === defaults.localHost,
  );
  const joining = enrollment !== "none";
  const invitationActive =
    enrollment === "issued" || enrollment === "pending" || enrollment === "unavailable";
  const syncNow = useMutation({
    mutationFn: () => haApiJson<{
      alreadyCopying?: boolean; accepted?: boolean; message?: string;
    }>("/api/v1/settings/ha/sync", { method: "POST", body: {} }),
  });
  const saveInterval = useMutation({
    mutationFn: (replicationIntervalMinutes: number | null) =>
      haApiJson<{ message?: string }>("/api/v1/settings/ha/interval", {
        method: "POST", body: { replicationIntervalMinutes },
      }),
  });
  useEffect(() => {
    const interval = status.replicationIntervalMinutes;
    if (typeof interval === "number" && ![1, 2, 5, 15, 30].includes(interval)) {
      setCustomInterval(String(interval));
    }
  }, [status.replicationIntervalMinutes]);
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
    ? `${status.operation.kind === "failback" ? "Switching back" : "Switching to the backup computer"} — apps stay paused until switching finishes.`
    : syncNow.isPending
      ? "Copying the latest data to the backup computer…"
      : switchover.isPending
        ? "Switching — pausing apps, copying the latest data, then finishing…"
        : createCluster.isPending
          ? "Making this the main computer…"
          : claimCode.isPending
            ? "Joining as the backup computer…"
            : setupAction.isPending
              ? "Working — checking everything on this computer…"
              : issueCode.isPending
                ? "Creating a single-use join code…"
                : cancelCode.isPending
                  ? "Cancelling the unused invitation…"
                  : null;

  const paired = status.enabled && status.members.length >= 2 && configured;
  const copyBlocked =
    !status.enabled
      ? "Turn Backup computer on first (step 1), then add the other computer."
      : status.members.length < 2
        ? "There is no other computer yet. Add one in steps 1–2 before copying."
        : !configured
          ? "Finish Approve in step 2 first. Setup is then saved automatically."
          : status.operation
            ? "Switching is already running. Wait for it to finish before copying."
            : status.role === "primary" && !status.sharedWrites
              ? "This computer is not confirmed as the main computer, so copying stays off. Check the other computer is reachable, then refresh."
              : status.role !== "primary" && status.role !== "standby" &&
                  status.role !== "quarantined"
                ? "Copying is not ready on this computer yet. Finish steps 1–2, then refresh."
                : null;
  const switchBlocked =
    status.role !== "primary"
      ? status.enabled
        ? "Switching runs from the main computer only, for safety. This is not the main computer, so switching stays off here. Copying can still be requested here."
        : "Turn Backup computer on first (step 1). Switching then works on the main computer."
      : status.operation
        ? "Switching is already running. Wait for it to finish before starting another."
        : !status.sharedWrites
          ? "This computer is not confirmed as the main computer, so switching stays off. Check the other computer is reachable, then refresh."
          : status.members.length < 2
            ? "There is no backup computer yet. Add one in steps 1–2 before switching."
            : !configured
              ? "Finish Approve in step 2 first. Setup is then saved automatically."
              : null;
  const operationsBlocked = copyBlocked ?? switchBlocked;
  const copyDisabled = copyBlocked !== null;
  const switchDisabled = switchBlocked !== null;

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
        kind === "failback" ? "Switched back." : "Switched to the backup computer.",
        "switchover",
      );
    } else if (kind === "leave") {
      void run(async () => {
        const result = await leaveReset.mutateAsync();
        if (!result.reset) throw new Error(result.reason ?? "Leaving is not possible right now.");
        setIssuedCode(null);
        setJoinCode("");
      }, "This computer left the pair. App data was not deleted. Join again any time with the main computer's IP address and a join code.", "leave");
    } else if (kind === "remove-member" && otherMember) {
      void run(async () => {
        const result = await removeMember.mutateAsync(otherMember);
        if (!result.removed) throw new Error(result.reason ?? "The other computer cannot be removed right now.");
      }, "Other computer removed from the pair.", "remove-member");
    } else if (kind === "discard-pending") {
      runSetup(
        { url: "/api/v1/settings/ha/admission", body: { action: "discard-pending" } },
        "Unfinished saved copy discarded.",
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
          <p className="mt-1">Fix the highlighted boxes below, then try again.</p>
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
          Experimental: joining alone does not approve the backup computer or copy data.
        </Notice>
      ) : null}

      <Stepper states={states} />

      {/* Step 1 — create or join */}
      <StepCard index={0} state={states[0]}>
        {!status.enabled ? (
          <>
            <p className="text-sm font-semibold text-fg-2">
              Backup computer is off on this computer. To turn it on, set{" "}
              <code className="font-mono text-[13px] font-bold text-fg">HOMEIO_HA_ENABLED=true</code>{" "}
              and{" "}
              <code className="font-mono text-[13px] font-bold text-fg">HOMEIO_HA_STATE_DIR</code>{" "}
              to a private folder on each computer, then restart Homeio. Create or join
              appears here once it is on.
            </p>
            <Notice>
              Heads up: turning this on stops apps changing data on a computer until it is the main
              computer (or you turn it off again). Turn it on when you are ready to create or join.
            </Notice>
          </>
        ) : status.role === "standalone" && joining ? (
          <>
            <p className="text-sm font-semibold text-fg-2">
              Joining is already in progress on this computer, so creating or joining again is off.
              Finish approval in step 2 to become the backup computer. Joining progress is shown
              in Pair details above.
            </p>
            {enrollment === "claiming" ? (
              <Notice>
                Joining is not confirmed yet. Check the main computer before trying again. Do not
                reset either computer — joining may already be recorded there.
              </Notice>
            ) : enrollment === "unavailable" ? (
              <Notice>
                Joining progress could not be read. Refresh before trying anything. Do not
                create or join over the top of it.
              </Notice>
            ) : null}
          </>
        ) : status.role === "standalone" ? (
          <>
            <p className="text-sm font-semibold text-fg-2">
              This computer is ready. Either make it the main computer, or join the main
              computer you already started. You&apos;ll need your password again.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={BTN_PRIMARY}
                disabled={busy || createCluster.isPending}
                onClick={() =>
                  void run(
                    () => createCluster.mutateAsync(),
                    "This is now the main computer. Next, make a join code for the backup computer.",
                    "cluster",
                  )
                }
              >
                {createCluster.isPending ? <Spinner /> : null}
                {createCluster.isPending ? "Creating…" : "Make this the main computer"}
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
                <span className="text-xs font-semibold text-fg-2">None found on this network — enter its IP address below. Search only finds computers with Backup computer on. The join code still proves it is the right computer.</span>
              ) : null}
            </div>
            <TextField
              label="Main computer's IP address"
              value={peerIp}
              onChange={editField(setPeerIp, "join", "peerHost")}
              placeholder="192.168.1.10"
              hint="The main computer's LAN or Tailscale IP address. Pasting its join code below fills this in. Everything else is set up automatically."
              errors={fieldErrorsFor("join", "peerHost")}
            />
            <JsonBox
              label="Paste a join code from the main computer"
              value={joinCode}
              onChange={(value) => {
                editField(setJoinCode, "join", "code", "joinCode")(value);
                // Fill the IP box from the code's own address when it is
                // still empty; a typed address always wins.
                const host = joinCodeEndpointHost(value);
                if (host && !peerIp.trim()) setPeerIp(host);
              }}
              placeholder="The single-use code from the main computer's step 1"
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
                  Let the main computer finish setup automatically (checks, settings and approval
                  over the private connection). Safety checks still run. Setup stops if checks
                  find a problem. Uncheck to do every step by hand.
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
                disabled={busy || !joinCode.trim() || !peerIp.trim() || peerIpIsOwnAddress || claimCode.isPending || hardware.data?.ok === false}
                onClick={() =>
                  void run(
                    async () => {
                      await claimCode.mutateAsync();
                      setJoinCode("");
                    },
                    "Joined. Finish approval in step 2 to become the backup computer.",
                    "join",
                  )
                }
              >
                {claimCode.isPending ? <Spinner /> : null}
                {claimCode.isPending ? "Joining…" : "Join as backup computer"}
              </button>
              {peerIpIsOwnAddress ? (
                <span className="text-xs font-semibold text-fg-2">
                  That is this computer&apos;s own address ({peerIp.trim()}), so joining cannot
                  work. Enter the main computer&apos;s IP address instead.
                </span>
              ) : hardware.data?.ok === false ? (
                <span className="text-xs font-semibold text-fg-2">
                  This computer is too weak, so joining is blocked. Fix the failed items first.
                </span>
              ) : !peerIp.trim() || !joinCode.trim() ? (
                <span className="text-xs font-semibold text-fg-2">
                  Enter the main computer&apos;s IP address and paste its join code to join.
                </span>
              ) : null}
            </div>
          </>
        ) : status.role === "primary" ? (
          <>
            <p className="text-sm font-semibold text-fg-2">
              This is the main computer. To add a backup computer, enter this computer&apos;s
              LAN or Tailscale address and create a join code. Paste the code into step 1
              on the backup computer.
            </p>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_140px]">
              <TextField
                label="This computer's address for the backup computer"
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
                  Enter this computer&apos;s address first — the backup computer uses it to reach back.
                </span>
              ) : invitationActive ? (
                <span className="text-xs font-semibold text-fg-2">
                  An invitation is already open. Cancel it below or finish approval before
                  creating another code.
                </span>
              ) : !Number.isInteger(Number(port)) || Number(port) < 1 || Number(port) > 65535 ? (
                <span className="text-xs font-semibold text-fg-2">
                  Port must be a whole number between 1 and 65535.
                </span>
              ) : null}
            </div>
            {enrollment === "pending" ? (
              <Notice tone="info">
                The backup computer has joined. Approve it in step 2. A new join code cannot
                be created until that finishes.
              </Notice>
            ) : enrollment === "unavailable" ? (
              <Notice>
                Joining progress could not be read, so creating a join code is paused. Refresh
                before trying again.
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
              ? "This computer joined as the backup computer. Finish approval below so it can receive saved copies."
              : REASON_TEXT[status.reason] ?? status.reason}
          </p>
        )}
      </StepCard>

      {/* Step 2 — precheck & approve */}
      <StepCard index={1} state={states[1]}>
        <p className="text-sm font-semibold text-fg-2">
          Before the backup computer is trusted, both computers run checks and you approve
          the result. Automatic setup does this in one click. No text has to be carried
          between computers. Every check still runs. You&apos;ll need your password again.
        </p>
        {status.role === "primary" && enrollment === "pending" ? (
          <div className="flex min-w-0 flex-col gap-2 rounded-2xl bg-bg px-4 py-3">
            {status.enrollment?.status === "pending" ? (
              <>
                <p className="text-sm font-semibold text-fg-2">
                  {status.enrollment.autoSetup ? (
                    <>
                      Confirm the backup computer&apos;s current IP address below. If its network
                      changed since joining, correct it here. Approve &amp; finish will update
                      the saved setup on both computers automatically.
                    </>
                  ) : (
                    <>
                      The backup computer joined without allowing automatic setup, so this computer
                      does not know where to reach it. On the backup computer, open Backup
                      computer settings, step 2, and press <strong>Allow automated setup</strong>.
                      Then enter the backup computer&apos;s IP address here and approve. Setup
                      only continues if the backup computer actually allowed it.
                    </>
                  )}
                </p>
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_140px]">
                  <TextField
                    label="Backup computer's IP address"
                    value={standbyIp}
                    onChange={editField(setStandbyIp, "setup-auto", "peerHost")}
                    placeholder="192.168.1.11"
                    hint="The backup computer's LAN or Tailscale IP address."
                    errors={fieldErrorsFor("setup-auto", "peerHost")}
                  />
                  <TextField
                    label="Backup computer port"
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
                        "Checks stopped automatic setup. The backup computer was not approved. See the problems below, fix them, then try again.",
                      );
                    }
                  }, "Setup finished automatically. The backup computer is approved. Copy the latest data in step 3 for the first saved copy.", "setup-auto")
                }
              >
                {autoSetup.isPending ? <Spinner /> : null}
                {autoSetup.isPending
                  ? "Setting up both computers…"
                  : "Approve & finish setup automatically"}
              </button>
              {status.enrollment?.status === "pending" &&
              !status.enrollment.autoSetup &&
              !standbyIp.trim() ? (
                <span className="text-xs font-semibold text-fg-2">
                  Enter the backup computer&apos;s IP address to approve.
                </span>
              ) : standbyPort.trim() !== "" &&
                (!Number.isInteger(Number(standbyPort)) ||
                  Number(standbyPort) < 1024 ||
                  Number(standbyPort) > 65535) ? (
                <span className="text-xs font-semibold text-fg-2">
                  Backup computer port must be a whole number between 1024 and 65535.
                </span>
              ) : null}
            </div>
            {autoIssues && autoIssues.length > 0 ? (
              <Notice tone="bad">
                Check problems: {autoIssues.join(", ")}. Fix these on the computers, then try
                again — or use the expert steps below.
              </Notice>
            ) : null}
          </div>
        ) : null}
        {status.role === "standalone" && enrollment === "claimed" ? (
          <div className="flex min-w-0 flex-col gap-2 rounded-2xl bg-bg px-4 py-3">
            {status.enrollment?.status === "claimed" && status.enrollment.autoSetup ? (
              <Notice tone="info">
                Automatic setup is allowed on this computer. Now open Backup computer settings
                on the main computer, step 2, and press Approve &amp; finish setup automatically.
                If it asks, enter this computer&apos;s IP address. This computer is waiting for
                approval. Nothing else is needed here.
              </Notice>
            ) : (
              <>
                <p className="text-sm font-semibold text-fg-2">
                  This computer is waiting for approval. It joined without allowing automatic
                  setup, so the main computer cannot finish setup by itself yet. Allow it here,
                  then approve on the main computer. Every safety check still runs. Setup stops
                  if checks find a problem. You&apos;ll need your password again.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={BTN_PRIMARY}
                    disabled={busy || grantConsent.isPending}
                    onClick={() =>
                      void run(
                        () => grantConsent.mutateAsync(),
                        "Automatic setup allowed on this computer. Now open Backup computer settings on the main computer, step 2, enter this computer's IP address, and press Approve & finish setup automatically.",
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
            Joining is not confirmed yet, so automatic setup cannot be allowed here yet.
            Check the waiting computer on the main computer (step 2) first. Do not reset
            either computer.
          </Notice>
        ) : null}
        <p className="text-xs font-semibold text-fg-2">
          Expert fallback: save addresses below, run checks on each computer, carry the
          text across, and approve by hand.
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={BTN_SECONDARY}
            disabled={busy || !status.enabled || setupAction.isPending}
            onClick={() =>
              runSetup(
                { url: "/api/v1/settings/ha/preflight", body: {} },
                "Checks finished. Carry the result (in Expert below) to the other computer.",
              )
            }
          >
            Run checks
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
              Show waiting computer
            </button>
          ) : null}
        </div>
        {status.enabled && status.role !== "primary" ? (
          <p className="text-xs font-semibold text-fg-2">
            This check runs on the main computer only.
            {enrollment === "claimed"
              ? " This computer is waiting for approval — approve on the main computer, step 2."
              : enrollment === "claiming"
                ? " Joining is not confirmed yet — check on the main computer, step 2."
                : " Join in step 1 first, then check on the main computer."}
          </p>
        ) : null}
        {!status.enabled ? (
          <p className="text-xs font-semibold text-fg-2">
            Available once Backup computer is on and this computer has created or joined a pair.
          </p>
        ) : null}
        <Advanced
          title="Expert — approval details (manual only)"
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
            The signed text you carry between computers. Build approval details from the
            other computer&apos;s checks. Approve on the main computer. Accept the receipt
            on the backup computer. Confirm back on the main computer.
          </p>
          <JsonBox
            label="Paste text from the other computer (approval details / receipt / confirmation)"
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
                ["build-evidence", "Build approval details", "Approval details built. Check there are no blocking problems, then save setup again with its expert plan code."],
                ["approve", "Approve backup computer (main computer)", "Approved. Carry the signed receipt to the backup computer."],
                ["accept", "Accept approval (backup computer)", "Approval accepted. Carry the signed confirmation back to the main computer."],
                ["acknowledge", "Confirm approval (main computer)", "Approval confirmed. Restart Homeio on both computers, then copy the latest data."],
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
              Discard unfinished saved copy
            </button>
          </div>
          {!transfer.trim() ? (
            <p className="text-xs font-semibold text-fg-2">
              Paste the text from the other computer to use these buttons.
            </p>
          ) : null}
          {output ? (
            <div className="motion-safe:animate-homeio-in">
              <JsonBox label="Result — carry this text to the other computer" value={output} readOnly />
            </div>
          ) : null}
        </Advanced>
      </StepCard>

      {/* Expert only — happy path never needs manual configuration. */}
      <Advanced title="Expert — manual setup (not needed normally)">
        <p className="text-sm font-semibold text-fg-2">
          Normal setup fills this in automatically when you approve. App folders, app data,
          files and the database are copied automatically. Only use this to repair or
          inspect setup by hand.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label="Other computer LAN/Tailscale address"
            value={peerHost}
            onChange={editField(setPeerHost, "config", "peerEndpoint", "peerHost")}
            placeholder="192.168.1.11"
            errors={fieldErrorsFor("config", "peerEndpoint", "peerHost")}
          />
          <TextField
            label="Other computer port"
            value={peerPort}
            onChange={editField(setPeerPort, "config", "peerEndpoint", "peerPort")}
            inputMode="numeric"
            errors={fieldErrorsFor("config", "peerEndpoint", "peerPort")}
          />
          <TextField
            label="This computer's LAN/Tailscale address"
            value={localHost}
            onChange={editField(setLocalHost, "config", "localEndpoint", "localHost", "host")}
            placeholder="192.168.1.10"
            errors={fieldErrorsFor("config", "localEndpoint", "localHost", "host")}
          />
          <TextField
            label="This computer's port"
            value={localPort}
            onChange={editField(setLocalPort, "config", "localEndpoint", "localPort", "port")}
            inputMode="numeric"
            errors={fieldErrorsFor("config", "localEndpoint", "localPort", "port")}
          />
          <TextField
            label="Other computer ID"
            value={peerNodeId}
            onChange={editField(
              setPeerNodeId,
              ["config", "admission", "preflight"],
              "peerNodeId",
            )}
            hint="Shown in Pair details on the other computer."
            errors={fieldErrorsFor(["config", "admission", "preflight"], "peerNodeId")}
          />
          <TextField
            label="Files folder on this computer"
            value={filesRoot}
            onChange={editField(setFilesRoot, "config", "filesRoot")}
            placeholder="/srv/homeio/files"
            errors={fieldErrorsFor("config", "filesRoot")}
          />
          <TextField
            label="Temporary copy folder on this computer"
            value={stagingRoot}
            onChange={editField(setStagingRoot, "config", "stagingRoot")}
            placeholder="/srv/homeio/ha-staging"
            hint="Where incoming saved copies wait before they are checked."
            errors={fieldErrorsFor("config", "stagingRoot")}
          />
        </div>
        <Advanced
          title="Expert — plan code (digest)"
          openWhen={Boolean(
            fieldErrorsFor(["config", "admission", "preflight"], "planDigest"),
          )}
        >
          <TextField
            label="Expert plan code (digest from approved checks)"
            value={planDigest}
            onChange={editField(
              setPlanDigest,
              ["config", "admission", "preflight"],
              "planDigest",
            )}
            hint="Normal setup fills this automatically. The code proves both computers agree exactly which folders are copied. Only change it by hand when repairing setup."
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
                "Setup saved on this computer. Save the matching setup on the other computer too.",
              )
            }
          >
            {setupAction.isPending ? <Spinner /> : null}
            Save setup
          </button>
          {configured ? (
            <Chip tone="ok">Setup saved</Chip>
          ) : status.enabled ? (
            <span className="text-xs font-semibold text-fg-2">
              Nothing saved yet — copying stays off until setup is saved on both computers.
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
          Copy the latest data any time, from either computer. On the backup
          computer, this asks the main computer to copy safely to here.
          Switching is manual and runs from the main computer only: apps
          pause, data is copied and checked, then the backup computer becomes
          the main computer. Homeio never switches by itself.
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={BTN_SECONDARY}
            disabled={busy || copyDisabled || syncNow.isPending}
            onClick={() =>
              void run(async () => {
                const result = await syncNow.mutateAsync();
                if (result?.alreadyCopying || result?.accepted) {
                  setActionDone(result.message ??
                    "Copying the latest data. Showing live progress below.");
                  return;
                }
                setActionDone(status.role === "primary"
                  ? "Copy finished. The backup computer has the latest checked saved copy."
                  : "Copy finished. This computer has the latest checked saved copy.");
              }, undefined, "sync")
            }
          >
            {syncNow.isPending || status.copyProgress?.active ? <Spinner /> : null}
            {syncNow.isPending || status.copyProgress?.active
              ? "Copying…" : "Copy latest data now"}
          </button>
          <button
            type="button"
            className={BTN_SECONDARY}
            disabled={busy || switchDisabled || switchover.isPending}
            onClick={() => setConfirm("switchover")}
          >
            {switchover.isPending ? <Spinner /> : null}
            {switchover.isPending ? "Switching…" : "Switch to backup computer…"}
          </button>
          <button
            type="button"
            className={BTN_SECONDARY}
            disabled={busy || switchDisabled || switchover.isPending}
            onClick={() => setConfirm("failback")}
          >
            Switch back to other computer…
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
        <HaCopyProgressCard
          progress={status.copyProgress}
          peerProgress={status.peerCopyProgress}
          role={status.role}
        />
        <section
          aria-label="Automatic copying"
          className="flex min-w-0 flex-col gap-3 rounded-[18px] border border-line bg-surface-2/60 px-4 py-3.5"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-sm font-extrabold text-fg">Automatic copying</h3>
              <p className="mt-0.5 text-xs font-semibold text-fg-2">
                {status.replicationIntervalMinutes === null
                  ? "Off — copy by hand with the button above."
                  : status.replicationIntervalMinutes === undefined
                    ? "Finish pairing to choose how often the latest data is copied."
                    : `Every ${status.replicationIntervalMinutes} minute${status.replicationIntervalMinutes === 1 ? "" : "s"}, from the main computer to the backup computer.`}
              </p>
            </div>
            <Chip tone={status.replicationIntervalMinutes ? "ok" : "off"}>
              {status.replicationIntervalMinutes
                ? `Every ${status.replicationIntervalMinutes} min`
                : "Off"}
            </Chip>
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Copy interval">
            {([1, 2, 5, 15, 30] as const).map((minutes) => (
              <button
                key={minutes}
                type="button"
                aria-pressed={status.replicationIntervalMinutes === minutes}
                disabled={busy || !paired || saveInterval.isPending}
                className={cn(
                  "min-h-10 rounded-full border px-3.5 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                  status.replicationIntervalMinutes === minutes
                    ? "border-accent-fill bg-accent-fill text-white"
                    : "border-line-strong bg-surface text-fg hover:border-accent-fill",
                )}
                onClick={() => {
                  setCustomIntervalError(null);
                  void run(async () => {
                    const result = await saveInterval.mutateAsync(minutes);
                    setActionDone(result.message ??
                      `Automatic copying saved: every ${minutes} minutes.`);
                  }, undefined, "interval");
                }}
              >
                {minutes} min
              </button>
            ))}
            <button
              type="button"
              aria-pressed={status.replicationIntervalMinutes === null}
              disabled={busy || !paired || saveInterval.isPending}
              className={cn(
                "min-h-10 rounded-full border px-3.5 text-sm font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                status.replicationIntervalMinutes === null
                  ? "border-accent-fill bg-accent-fill text-white"
                  : "border-line-strong bg-surface text-fg hover:border-accent-fill",
              )}
              onClick={() => {
                setCustomIntervalError(null);
                void run(async () => {
                  const result = await saveInterval.mutateAsync(null);
                  setActionDone(result.message ?? "Automatic copying is Off.");
                }, undefined, "interval");
              }}
            >
              Off
            </button>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-44 flex-1 flex-col gap-1 text-xs font-bold text-fg-2">
              Custom interval (minutes)
              <input
                inputMode="numeric"
                pattern="[0-9]*"
                value={customInterval}
                disabled={busy || !paired || saveInterval.isPending}
                placeholder="1 to 60"
                aria-invalid={Boolean(customIntervalError ||
                  fieldErrorsFor("interval", "replicationIntervalMinutes"))}
                className={FIELD}
                onChange={(event) => {
                  setCustomInterval(event.target.value);
                  setCustomIntervalError(null);
                  clearFieldErrors("interval", ["replicationIntervalMinutes"]);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    document.getElementById("ha-save-custom-interval")?.click();
                  }
                }}
              />
            </label>
            <button
              id="ha-save-custom-interval"
              type="button"
              className={BTN_SECONDARY}
              disabled={busy || !paired || saveInterval.isPending}
              onClick={() => {
                const text = customInterval.trim();
                const minutes = /^\d+$/.test(text) ? Number(text) : NaN;
                if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60) {
                  setCustomIntervalError(
                    "Enter a whole number from 1 to 60 minutes, or choose Off.");
                  return;
                }
                setCustomIntervalError(null);
                void run(async () => {
                  const result = await saveInterval.mutateAsync(minutes);
                  setActionDone(result.message ??
                    `Automatic copying saved: every ${minutes} minutes.`);
                }, undefined, "interval");
              }}
            >
              {saveInterval.isPending ? <Spinner /> : null}
              Save custom interval
            </button>
          </div>
          {(customIntervalError ||
            fieldErrorsFor("interval", "replicationIntervalMinutes")?.[0]) ? (
            <p role="alert" className="text-xs font-bold text-danger-ink">
              {customIntervalError ??
                fieldErrorsFor("interval", "replicationIntervalMinutes")?.[0]}
            </p>
          ) : null}
          <div className="grid gap-x-6 gap-y-1 text-xs font-semibold text-fg-2 sm:grid-cols-2">
            <p>
              Latest copy:{" "}
              <span className="text-fg">
                {status.lastCopyAtMs
                  ? new Date(status.lastCopyAtMs).toLocaleString()
                  : "No copy has finished yet"}
              </span>
            </p>
            <p>
              Next copy:{" "}
              <span className="text-fg">
                {status.replicationIntervalMinutes === null
                  ? "Off — copy by hand"
                  : status.nextCopyAtMs
                    ? new Date(status.nextCopyAtMs).toLocaleString()
                    : paired
                      ? "Waiting for the main computer to report its schedule"
                      : "After pairing is finished"}
              </span>
            </p>
          </div>
        </section>
        {operationsBlocked ? (
          <p className="text-xs font-semibold text-fg-2">{operationsBlocked}</p>
        ) : (
          <p className="text-xs font-semibold text-fg-2">
            Ready. Apps pause briefly while copying. After switching, the old
            main computer stays paused until data is copied back to it.
          </p>
        )}
      </StepCard>

      {status.enabled ? (
        <section aria-label="Leave or reset backup computer" className={cn(CARD, "flex min-w-0 flex-col gap-3 motion-safe:animate-homeio-in")}>
          <h3 className="text-base font-extrabold text-fg">Leave / reset</h3>
          <p className="text-sm font-semibold text-fg-2">
            Pressed join on both computers, or want out? Leave here. Your app data is never
            deleted. If both computers think they are main, keep one, reset the other, then
            join again with an IP address and join code.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={BTN_SECONDARY} disabled={busy} onClick={() => setConfirm("leave")}>
              Leave / reset this computer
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
                  }, "Waiting invitation cancelled.", "cancel-pending")
                }
              >
                Cancel waiting invitation
              </button>
            ) : null}
            {status.role === "primary" && otherMember ? (
              <button type="button" className={BTN_SECONDARY} disabled={busy} onClick={() => setConfirm("remove-member")}>
                Remove other computer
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
                }, "Details exported (no secrets, codes or file paths).", "diagnostics")
              }
            >
              Export details
            </button>
          </div>
          {status.role === "primary" && status.members.length > 1 ? (
            <p className="text-xs font-semibold text-fg-2">
              This is the main computer and another computer is paired with it. Switch first or
              remove the other computer before leaving. Automatic switching is off because
              there is no safety lock yet.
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
  preflight: "Checks",
  admission: "Approval",
  membership: "Pairing",
  connection: "Connection to other computer",
  replication: "Copying latest data",
  capacity: "Space check",
  isolation: "Paused for safety",
  handoff: "Switching computers",
  activation: "Becoming main computer",
  ingress: "Internet tunnel",
  recovery: "Recovery",
};

const LOG_REASON_TEXT: Record<NonNullable<HaAuditLogEntry["reason"]>, string> = {
  identity: "the other computer did not match",
  generation: "the pair version moved on",
  incompatible: "the computers are not compatible",
  capacity: "not enough space",
  unreachable: "the other computer could not be reached",
  timeout: "timed out",
  integrity: "the safety check failed",
  interrupted: "interrupted before it finished",
  ownership: "which computer is main could not be checked",
  unsupported: "not supported on this computer",
  io: "storage problem",
  busy: "another backup-computer job was running",
  stale: "the information was out of date",
  cancelled: "cancelled",
  "plan-mismatch": "the saved copy setup (folders) differs between the two computers",
  "checkpoint-pending": "an earlier copy is still unfinished on the backup computer",
  "app-not-stopped": "an app did not stop in time",
  "app-state-unknown": "an app was in an unknown or changing state",
  "dataset-mismatch": "the folders offered for copying did not match the saved setup",
  "peer-rejected": "the other computer turned the request away",
  "switch-grant-mismatch": "the signed switch grant did not match the saved pairing",
  "config-missing": "backup-computer setup is not saved on this computer",
  tunnel: "the internet tunnel could not be fenced safely",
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
      entry.generation ? `pair version ${entry.generation}` : "",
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
function HaLogs({ status, configured }: { status: HaStatus; configured: boolean }) {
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
    { id: "sync", label: "Copy" },
    { id: "failover", label: "Switch" },
    { id: "admission", label: "Setup" },
    { id: "problems", label: "Problems" },
  ];
  return (
    <section aria-label="Backup computer activity logs" className={cn(CARD, "motion-safe:animate-homeio-in")}>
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
        <button
          type="button"
          className={BTN_SECONDARY}
          onClick={() => {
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
              logs: query.data ?? null,
            };
            const blob = new Blob([JSON.stringify(diagnostics, null, 2)], {
              type: "application/json",
            });
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = "homeio-ha-diagnostics.json";
            link.click();
            URL.revokeObjectURL(url);
          }}
        >
          Download diagnostics
        </button>
      </div>
      <p className="mt-2 text-sm font-semibold text-fg-2">
        Recent backup-computer activity on this computer — setup, copying, switching and
        problems with their exact reasons, newest first. Only the last 128 events are kept.
        This list refreshes itself every 10 seconds. Diagnostics contain no secrets, join
        codes or file paths.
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
          <Notice tone="bad">Could not read the activity log. Nothing has been changed — try Refresh.</Notice>
        </div>
      ) : visible.length === 0 ? (
        <p className="mt-4 rounded-2xl bg-bg px-4 py-3 text-sm font-semibold text-fg-2">
          {events.length === 0
            ? "No activity yet. Create or join a pair and activity will appear here."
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
              entry.generation ? `pair version ${entry.generation}` : null,
              entry.bytes !== undefined ? `${formatLogBytes(entry.bytes)} sent` : null,
              entry.durationMs !== undefined
                ? `${(entry.durationMs / 1000).toFixed(1)}s`
                : null,
              entry.peerId ? "other computer" : null,
              null,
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
                <Chip tone={logResultTone(entry.result)}>{{ started: "Started", succeeded: "Finished", failed: "Failed", blocked: "Stopped", cancelled: "Cancelled" }[entry.result]}</Chip>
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
    refetchInterval: (query) => {
      const data = query.state.data;
      if (data?.copyProgress?.active || data?.peerCopyProgress?.active) return 1_000;
      return data?.enrollment?.status === "issued" ? 3_000 : 10_000;
    },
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
      <div aria-label="Loading backup computer status" className="flex flex-col gap-3.5">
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
          Loading backup computer status…
        </p>
      </div>
    );
  }
  if (!status) {
    return (
      <div className="flex flex-col items-start gap-3 motion-safe:animate-homeio-in">
        <Notice tone="bad">
          Could not read backup-computer status. Nothing has been changed — check Homeio is running, then try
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
        label="Backup computer"
        icon="auto-heal"
        title={status.enabled ? roleLabel(status) : "Single computer"}
        sub={
          status.enabled &&
          status.role === "standalone" &&
          status.enrollment &&
          status.enrollment.status !== "none"
            ? "Joining is already in progress on this computer. Finish approval below. Do not create or join again."
            : status.enabled && status.role === "standalone"
              ? "This computer is not paired yet. Make it the main computer, or join the main computer you already started."
              : (REASON_TEXT[status.reason] ?? status.reason)
        }
        chips={[
          { text: roleLabel(status), tone: roleTone(status) },
          { text: health.text, tone: health.tone },
          status.operation
            ? {
                text: `${status.operation.kind === "failback" ? "Switching back" : "Switching to backup computer"} · ${STAGE_TEXT[status.operation.stage] ?? status.operation.stage}`,
                tone: "warn" as Tone,
              }
            : { text: "Manual switching", tone: "info" as Tone },
        ]}
        stats={[
          { label: "Computers", value: String(status.members.length || 1) },
          {
            label: "Pair version",
            value: status.generation === null ? "—" : String(status.generation),
          },
        ]}
      />
      <section aria-label="Pair details" className={cn(CARD, "py-3 motion-safe:animate-homeio-in")}>
        <div className="grid gap-x-8 sm:grid-cols-2">
          <Row label="This computer" value={roleLabel(status)} />
          <Row
            label="Switching"
            value={
              status.operation ? `${status.operation.kind === "failback" ? "Switching back" : "Switching to backup computer"} · ${STAGE_TEXT[status.operation.stage] ?? status.operation.stage}` : "None running"
            }
          />
          <Row label="This computer ID" value={status.nodeId ?? "—"} />
          <Row label="Main computer ID" value={status.primaryNodeId ?? "—"} />
          <Row label="Pair ID" value={status.clusterId ?? "—"} />
          {status.enrollment && status.enrollment.status !== "none" ? (
            <Row label="Joining" value={ENROLLMENT_TEXT[status.enrollment.status]} />
          ) : null}
          <Row
            label="Latest copy"
            value={status.lastCopyAtMs
              ? new Date(status.lastCopyAtMs).toLocaleString()
              : "No copy has finished yet"}
          />
          <Row
            label="Automatic copying"
            value={status.replicationIntervalMinutes === null
              ? "Off — copy by hand"
              : status.replicationIntervalMinutes === undefined
                ? "Not set yet"
                : `Every ${status.replicationIntervalMinutes} minute${status.replicationIntervalMinutes === 1 ? "" : "s"}`}
          />
          <Row
            label="Next copy"
            value={status.replicationIntervalMinutes === null
              ? "Off — copy by hand"
              : status.nextCopyAtMs
                ? new Date(status.nextCopyAtMs).toLocaleString()
                : "Waiting for the main computer"}
          />
          <Row label="Automatic switching" value="Off — switching is manual" />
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
                {member === status.nodeId ? "This computer" : member.slice(0, 8)}
                {member === status.primaryNodeId ? " · main computer" : ""}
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
      <HaLogs status={status} configured={configured} />
    </div>
  );
}
