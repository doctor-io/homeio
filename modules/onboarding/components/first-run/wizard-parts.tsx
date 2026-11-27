"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { Check, ChevronLeft, ChevronRight } from "@/components/icons/platform-icons";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";

/** Content rises in after the card has settled, as on the canvas. */
export const RISE = "animate-[homeio-wiz-rise_480ms_cubic-bezier(0.2,0.8,0.2,1)_both]";
export const RISE_120 = "animate-[homeio-wiz-rise_480ms_120ms_cubic-bezier(0.2,0.8,0.2,1)_both]";
export const RISE_340 = "animate-[homeio-wiz-rise_480ms_340ms_cubic-bezier(0.2,0.8,0.2,1)_both]";
export const RISE_420 = "animate-[homeio-wiz-rise_480ms_420ms_cubic-bezier(0.2,0.8,0.2,1)_both]";

export const WIZARD_FIELD =
  "h-[52px] w-full min-w-0 rounded-2xl border border-line-strong bg-surface px-[18px] text-base font-semibold text-fg outline-none focus:border-2 focus:border-accent-fill disabled:opacity-60";

export function WizardField({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-sm font-bold">
      {label}
      {children}
      {hint ? <span className="text-[13px] font-semibold text-fg-2">{hint}</span> : null}
    </label>
  );
}

/** Back on the left, Skip and the main action on the right. */
export function StepFooter({
  next,
  onNext,
  nextDisabled,
  busy,
  onBack,
  onSkip,
  leading,
  backLabel = "Back",
  skipLabel = "Skip for now",
}: {
  next: string;
  onNext: () => void;
  nextDisabled?: boolean;
  busy?: boolean;
  onBack?: () => void;
  onSkip?: () => void;
  leading?: ReactNode;
  backLabel?: string;
  skipLabel?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-2.5 pt-1", RISE_420)}>
      {leading}
      {onBack ? (
        <button
          type="button"
          onClick={onBack}
          disabled={busy}
          className="flex h-[52px] items-center gap-2 rounded-full bg-window-control pr-5 pl-4 text-[15px] font-bold hover:bg-hover disabled:opacity-60"
        >
          <ChevronLeft className="size-4" strokeWidth={2.6} />
          {backLabel}
        </button>
      ) : null}
      <span className="flex-1" />
      {onSkip ? (
        <button type="button" onClick={onSkip} disabled={busy} className="h-[52px] rounded-full px-[18px] text-[15px] font-bold text-fg-2 hover:text-fg disabled:opacity-60">
          {skipLabel}
        </button>
      ) : null}
      <button
        type="submit"
        onClick={(event) => {
          event.preventDefault();
          onNext();
        }}
        disabled={nextDisabled || busy}
        className="flex h-[52px] items-center gap-2.5 rounded-full bg-accent-fill pr-[22px] pl-7 text-base font-extrabold text-white shadow-[0_8px_24px_rgba(26,102,224,0.35)] hover:brightness-110 disabled:opacity-50 disabled:hover:brightness-100"
      >
        {busy ? "One moment…" : next}
        <ChevronRight className="size-4" strokeWidth={2.6} />
      </button>
    </div>
  );
}

/** A selectable card: a radio among choices, or a checkbox for several. */
export function ChoiceCard({
  role = "radio",
  checked,
  onSelect,
  icon,
  logo,
  title,
  detail,
  extra,
  badge,
  className,
}: {
  role?: "radio" | "checkbox";
  checked: boolean;
  onSelect: () => void;
  icon?: HomeioIconName;
  logo?: ReactNode;
  title: string;
  detail?: string;
  extra?: string;
  badge?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      role={role}
      aria-checked={checked}
      onClick={onSelect}
      className={cn(
        "relative flex min-w-0 flex-col items-start gap-2.5 rounded-[22px] border-2 bg-surface p-4 text-left shadow-[var(--shadow-hairline)] transition-colors",
        checked ? "border-accent-fill" : "border-transparent hover:border-line-strong",
        className,
      )}
    >
      <span className="flex w-full items-center justify-between gap-2">
        {icon ? <HomeioIcon name={icon} size={46} /> : logo}
        {badge ? (
          <span className="flex h-6 items-center rounded-full bg-ok-soft px-2.5 text-xs font-extrabold text-ok-ink">{badge}</span>
        ) : role === "checkbox" ? (
          <span
            aria-hidden
            className={cn(
              "flex size-[22px] shrink-0 items-center justify-center rounded-full",
              checked ? "bg-accent-fill text-white" : "border-2 border-line-strong",
            )}
          >
            {checked ? <Check className="size-3" strokeWidth={3.6} /> : null}
          </span>
        ) : (
          <span aria-hidden className={cn("size-[22px] shrink-0 rounded-full", checked ? "border-[7px] border-accent-fill" : "border-2 border-line-strong")} />
        )}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-base font-extrabold">{title}</span>
        {detail ? <span className="text-[13px] leading-snug font-medium text-fg-2">{detail}</span> : null}
      </span>
      {extra ? <span className="text-[13px] font-extrabold text-fg-2">{extra}</span> : null}
    </button>
  );
}

/** Numbered how-to lines beside a QR code. */
export function HowTo({ lines }: { lines: string[] }) {
  return (
    <ol className="flex flex-col gap-3.5">
      {lines.map((line, index) => (
        <li key={line} className="flex items-start gap-3">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-info-soft text-sm font-extrabold text-info-ink">{index + 1}</span>
          <span className="pt-1 text-[15.5px] font-semibold">{line}</span>
        </li>
      ))}
    </ol>
  );
}

export function StepError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="rounded-2xl bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink">
      {children}
    </p>
  );
}

export function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** POST or PUT JSON, and turn the server's error into an exception with its words. */
export async function sendJson<T = unknown>(url: string, method: "POST" | "PUT", body: unknown, fallback: string): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as { data?: T; error?: string };
  if (!response.ok) throw new Error(json.error ?? fallback);
  return json.data as T;
}
