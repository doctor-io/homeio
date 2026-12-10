"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { Pencil } from "@/components/icons/platform-icons";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";

/**
 * The pieces every settings section is drawn with, as on the canvas's
 * CSettingsX board: a summary card ("hero") on top, then a two-column grid of
 * cards made of rows, galleries, tiles or a log.
 */

export type Tone = "ok" | "info" | "warn" | "off" | "bad";

const TONES: Record<Tone, { chip: string; dot: string }> = {
  ok: { chip: "bg-ok-soft text-ok-ink", dot: "bg-ok" },
  info: { chip: "bg-info-soft text-info-ink", dot: "bg-accent-fill" },
  warn: { chip: "bg-warn-soft text-warn-ink", dot: "bg-warn" },
  off: { chip: "bg-surface-2 text-fg-2", dot: "bg-fg-3" },
  bad: { chip: "bg-danger-soft text-danger-ink", dot: "bg-danger" },
};

const SHADOW = "shadow-[var(--shadow-hairline)]";

export const PRIMARY_BUTTON =
  "h-11 shrink-0 rounded-full bg-accent-fill px-[18px] text-sm font-extrabold whitespace-nowrap text-white hover:brightness-110 disabled:opacity-50 disabled:hover:brightness-100";
export const SECONDARY_BUTTON =
  "h-11 shrink-0 rounded-full bg-surface-2 px-5 text-[15px] font-extrabold whitespace-nowrap text-fg hover:bg-surface-3 disabled:opacity-50";

/** Section title: the group above, the name below, the section's one action on the right. */
export function SectionHeader({
  group,
  title,
  onOpenNav,
  children,
}: {
  group: string;
  title: string;
  /** Narrow windows hide the sidebar; this brings it back. */
  onOpenNav?: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-end gap-3">
      <div className="flex min-w-[min(100%,220px)] flex-1 flex-col gap-0.5">
        {onOpenNav ? (
          <button
            type="button"
            onClick={onOpenNav}
            className="self-start text-[13px] font-bold text-link hover:underline @3xl/settings:hidden"
          >
            ‹ All settings
          </button>
        ) : null}
        <span className="text-[13px] font-bold text-fg-2">{group}</span>
        <h1 className="text-[32px] leading-tight font-extrabold tracking-[-0.02em]">{title}</h1>
      </div>
      {children}
    </div>
  );
}

export function Chip({ tone, children, pulse = false, className }: { tone: Tone; children: ReactNode; pulse?: boolean; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex h-[26px] max-w-full min-w-0 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-extrabold whitespace-nowrap",
        TONES[tone].chip,
        className,
      )}
    >
      <span aria-hidden className={cn("size-[7px] shrink-0 rounded-full", TONES[tone].dot, pulse && "animate-homeio-pulse")} />
      <span className="truncate">{children}</span>
    </span>
  );
}

export type HeroStat = { label: string; value: string };
export type HeroChip = { text: string; tone: Tone };

/** The summary card under the title. */
export function Hero({
  label,
  icon,
  iconSize = 76,
  avatar,
  title,
  onRename,
  sub,
  chips = [],
  actions,
  stats,
  aside,
}: {
  label: string;
  icon?: HomeioIconName;
  iconSize?: number;
  avatar?: string;
  title: string;
  onRename?: () => void;
  sub: ReactNode;
  chips?: HeroChip[];
  actions?: ReactNode;
  stats?: HeroStat[];
  /** Anything else on the right, such as the network path. */
  aside?: ReactNode;
}) {
  return (
    <section
      aria-label={`${label} summary`}
      className={cn("flex shrink-0 flex-wrap items-center gap-x-[22px] gap-y-4 rounded-[26px] bg-surface py-4 pr-[22px] pl-4", SHADOW)}
    >
      {icon ? (
        <span className="flex size-[120px] shrink-0 items-center justify-center rounded-[28px] bg-bg">
          <HomeioIcon name={icon} size={iconSize} className="animate-homeio-float" />
        </span>
      ) : null}
      {avatar ? (
        <span className="m-2 flex size-[104px] shrink-0 items-center justify-center rounded-full bg-accent-fill text-[44px] font-extrabold text-white shadow-[0_0_0_5px_var(--bg)]">
          {avatar}
        </span>
      ) : null}
      <div className="flex min-w-[min(100%,260px)] flex-1 flex-col gap-1.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <h2 className="truncate text-[30px] leading-tight font-extrabold tracking-[-0.02em]">{title}</h2>
          {onRename ? (
            <button
              type="button"
              aria-label="Rename"
              onClick={onRename}
              className="flex size-[34px] shrink-0 items-center justify-center rounded-full bg-window-control text-fg hover:bg-hover"
            >
              <Pencil className="size-[15px]" strokeWidth={2.4} />
            </button>
          ) : null}
        </div>
        <span className="text-[14.5px] font-semibold text-fg-2">{sub}</span>
        {chips.length > 0 ? (
          <div className="mt-1 flex min-w-0 flex-wrap gap-2">
            {chips.map((chip) => (
              <Chip key={chip.text} tone={chip.tone} pulse className="h-[30px] px-3 text-[13px]">
                {chip.text}
              </Chip>
            ))}
          </div>
        ) : null}
        {actions ? <div className="mt-2 flex flex-wrap gap-2.5">{actions}</div> : null}
      </div>
      {stats && stats.length > 0 ? (
        <div className="grid w-full shrink-0 grid-cols-2 gap-2 @4xl/settings:w-[320px]">
          {stats.map((stat) => (
            <span key={stat.label} className="flex min-w-0 flex-col gap-px rounded-2xl bg-bg px-3.5 py-2.5">
              <span className="text-[12.5px] font-bold text-fg-2">{stat.label}</span>
              <span className="truncate text-[19px] font-extrabold tracking-[-0.01em]">{stat.value}</span>
            </span>
          ))}
        </div>
      ) : null}
      {aside}
    </section>
  );
}

/** "Internet → Router → homeio": how the server reaches the internet. */
export function NetworkPath({ steps }: { steps: { icon: HomeioIconName; label: string; sub: string }[] }) {
  return (
    <div aria-label="How this server reaches the internet" className="flex shrink-0 items-center rounded-[20px] bg-bg px-4 py-3">
      {steps.map((step, index) => (
        <span key={step.label} className="flex items-center">
          <span className="flex w-[108px] flex-col items-center gap-1.5 text-center">
            <HomeioIcon name={step.icon} size={46} />
            <span className="max-w-full truncate text-[13px] font-extrabold">{step.label}</span>
            <span className="max-w-full truncate text-xs font-semibold text-fg-2">{step.sub}</span>
          </span>
          {index < steps.length - 1 ? <span aria-hidden className="mb-10 h-[3px] w-9 rounded-sm bg-accent-fill" /> : null}
        </span>
      ))}
    </div>
  );
}

/** The two-column grid of cards; a wide card spans both columns. */
export function CardGrid({ children }: { children: ReactNode }) {
  return <div className="grid shrink-0 grid-cols-1 items-start gap-3 @4xl/settings:grid-cols-2">{children}</div>;
}

export function Card({
  title,
  wide = false,
  roadmap = false,
  cta,
  children,
  className,
}: {
  title: string;
  wide?: boolean;
  /** Planned, not built: shown as on the canvas, with nothing to press. */
  roadmap?: boolean;
  /** A small button beside the title, such as "Update all". */
  cta?: { label: string; onClick: () => void; disabled?: boolean };
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-label={title}
      className={cn("flex min-w-0 flex-col rounded-[22px] bg-surface px-[18px] pt-4 pb-2.5", SHADOW, wide && "@4xl/settings:col-span-2", className)}
    >
      <div className="flex items-center justify-between gap-2.5 pb-2">
        <h2 className="text-base font-extrabold">{title}</h2>
        {cta ? (
          <button
            type="button"
            onClick={cta.onClick}
            disabled={cta.disabled}
            className="h-[34px] shrink-0 rounded-full bg-info-soft px-3.5 text-[13px] font-extrabold text-info-ink hover:brightness-95 disabled:opacity-50"
          >
            {cta.label}
          </button>
        ) : null}
        {roadmap ? (
          <span className="inline-flex h-6 shrink-0 items-center rounded-full bg-roadmap-soft px-2.5 text-xs font-extrabold text-roadmap-ink">
            Roadmap
          </span>
        ) : null}
      </div>
      {children}
    </section>
  );
}

/** One line of a card: icon, label with a hint under it, and a control or value on the right. */
export function Row({
  icon,
  logo,
  label,
  hint,
  children,
  disabled = false,
}: {
  icon?: HomeioIconName;
  /** An app logo instead of a house icon, on the white squircle. */
  logo?: ReactNode;
  label: ReactNode;
  hint?: ReactNode;
  children?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <div className={cn("flex min-h-12 items-center gap-3 border-t border-line py-1.5", disabled && "opacity-60")}>
      {icon ? <HomeioIcon name={icon} size={38} /> : null}
      {logo}
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="text-[14.5px] font-bold">{label}</span>
        {hint ? <span className="text-[12.5px] font-medium text-fg-2">{hint}</span> : null}
      </span>
      {children}
    </div>
  );
}

export function RowValue({ children }: { children: ReactNode }) {
  return <span className="max-w-[55%] truncate text-right text-sm font-bold text-fg/90">{children}</span>;
}

export function RowButton({
  children,
  tone = "default",
  onClick,
  href,
  disabled,
  title,
}: {
  children: ReactNode;
  tone?: "default" | "primary" | "danger";
  onClick?: () => void;
  /** Opens in a new tab, for rows that lead out of Homeio. */
  href?: string;
  disabled?: boolean;
  title?: string;
}) {
  const className = cn(
    "h-[34px] shrink-0 rounded-full px-3.5 text-[13px] font-extrabold whitespace-nowrap disabled:opacity-50",
    href && "inline-flex items-center",
    tone === "primary"
      ? "bg-accent-fill text-white hover:brightness-110"
      : tone === "danger"
        ? "bg-danger-soft text-danger-ink hover:brightness-95"
        : "bg-surface-2 text-fg hover:bg-surface-3",
  );
  if (href) {
    return (
      <a href={href} target="_blank" rel="noreferrer" title={title} className={className}>
        {children}
      </a>
    );
  }
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={title} className={className}>
      {children}
    </button>
  );
}

export function RowSwitch({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return <Switch aria-label={label} checked={checked} onCheckedChange={onChange} disabled={disabled} />;
}

/** "Warn me above": the value over a short bar. */
export function RowBar({ value, percent, color }: { value: string; percent: number; color: string }) {
  return (
    <span className="flex w-[150px] shrink-0 flex-col items-end gap-1">
      <span className="text-[13px] font-bold">{value}</span>
      <span className="block h-1.5 w-full rounded-full bg-line">
        <span className="block h-1.5 rounded-full" style={{ width: `${Math.max(0, Math.min(100, percent))}%`, background: color }} />
      </span>
    </span>
  );
}

export function Gallery({ cols = 3, children }: { cols?: 2 | 3 | 4; children: ReactNode }) {
  return (
    <div
      className={cn(
        "grid grid-cols-1 gap-2.5 pt-0.5 pb-2",
        cols === 2 && "@2xl/settings:grid-cols-2",
        cols === 3 && "@2xl/settings:grid-cols-2 @5xl/settings:grid-cols-3",
        cols === 4 && "@2xl/settings:grid-cols-2 @5xl/settings:grid-cols-4",
      )}
    >
      {children}
    </div>
  );
}

/** A card inside a gallery: a device, a service, a place backups go. */
export function GalleryItem({
  icon,
  title,
  sub,
  chip,
  tone,
  action,
  bar,
}: {
  icon: HomeioIconName;
  title: string;
  sub: string;
  chip: string;
  tone: Tone;
  action?: { label: string; onClick: () => void; disabled?: boolean };
  bar?: { percent: number; color: string };
}) {
  return (
    <div aria-label={title} className="flex min-w-0 flex-col gap-2.5 rounded-[18px] bg-bg p-3.5">
      <div className="flex items-center gap-3">
        <HomeioIcon name={icon} size={46} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-[15px] font-extrabold">{title}</span>
          <span className="line-clamp-2 text-[12.5px] font-semibold text-fg-2">{sub}</span>
        </span>
      </div>
      {bar ? (
        <span className="block h-[7px] rounded-full bg-line">
          <span className="block h-[7px] rounded-full" style={{ width: `${Math.max(1, Math.min(100, bar.percent))}%`, background: bar.color }} />
        </span>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <Chip tone={tone}>{chip}</Chip>
        {action ? (
          <button
            type="button"
            onClick={action.onClick}
            disabled={action.disabled}
            className="h-8 shrink-0 rounded-full bg-surface px-3 text-[12.5px] font-extrabold whitespace-nowrap hover:bg-hover disabled:opacity-50"
          >
            {action.label}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function Tiles({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-1 gap-2.5 pt-0.5 pb-2 @2xl/settings:grid-cols-2 @5xl/settings:grid-cols-4">{children}</div>;
}

export function Tile({
  icon,
  title,
  sub,
  onClick,
  href,
  disabled,
}: {
  icon: HomeioIconName;
  title: string;
  sub: string;
  onClick?: () => void;
  href?: string;
  disabled?: boolean;
}) {
  const body = (
    <>
      <HomeioIcon name={icon} size={40} lift />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-[14.5px] font-extrabold">{title}</span>
        <span className="truncate text-[12.5px] font-semibold text-fg-2">{sub}</span>
      </span>
    </>
  );
  const className =
    "flex min-w-0 items-center gap-3 rounded-[18px] bg-bg p-3 text-left text-fg transition-colors hover:bg-hover disabled:pointer-events-none disabled:opacity-55";
  if (href) {
    return (
      <a href={href} target="_blank" rel="noreferrer" className={className}>
        {body}
      </a>
    );
  }
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={className}>
      {body}
    </button>
  );
}

/** Terminal output, dark in both themes. */
export function LogBlock({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <pre
      className={cn(
        "mt-1 mb-2 overflow-x-auto rounded-[14px] bg-[#1B1C22] px-3.5 py-3 font-mono text-xs leading-[1.7] whitespace-pre-wrap text-[#D8DBE0]",
        className,
      )}
    >
      {children}
    </pre>
  );
}

/** A problem worth a line of its own, near what caused it. */
export function Notice({ tone = "warn", children }: { tone?: "warn" | "bad" | "info"; children: ReactNode }) {
  return (
    <p
      role={tone === "bad" ? "alert" : undefined}
      className={cn(
        "rounded-2xl px-4 py-3 text-sm font-semibold",
        tone === "bad" ? "bg-danger-soft text-danger-ink" : tone === "info" ? "bg-info-soft text-info-ink" : "bg-warn-soft text-warn-ink",
      )}
    >
      {children}
    </p>
  );
}

/** Inputs inside settings dialogs, as in the custom app form. */
export const FIELD =
  "h-11 w-full min-w-0 rounded-[14px] border border-line-strong bg-surface px-3.5 text-sm font-semibold text-fg outline-none focus:border-accent-fill focus:ring-[3px] focus:ring-ring/30 disabled:opacity-60";

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="text-[13px] font-bold text-fg-2">{label}</span>
      {children}
      {hint ? <span className="text-[12.5px] font-medium text-fg-2">{hint}</span> : null}
    </label>
  );
}

/** The error a failed request left, as a sentence. */
export function errorText(error: unknown, fallback = "That didn’t work.") {
  return error instanceof Error && error.message ? error.message : fallback;
}
