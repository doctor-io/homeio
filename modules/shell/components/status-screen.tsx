"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { useDomTheme } from "@/hooks/useDomTheme";
import { resolveWallpaperSrc } from "@/lib/desktop/appearance";
import { cn } from "@/lib/utils";
import { useResolvedWallpaper } from "@/modules/shell/hooks/useResolvedWallpaper";
import { type ReactNode } from "react";

// The system screens of the canvas ("9 · System states"): the wallpaper
// blurred under a veil, one card in the middle with the server illustration,
// a title, a sentence, and the steps or details the moment needs.

export type StatusStep = {
  label: string;
  detail?: string;
  state: "done" | "now" | "later";
};

type StatusScreenProps = {
  title: string;
  body: string;
  /** Defaults to the Homeio box, floating while something is in progress. */
  illustration?: HomeioIconName;
  steps?: StatusStep[];
  action?: ReactNode;
  /** Shown under the action: detail a waiting person may want, not a control. */
  details?: ReactNode;
  /** A small line at the bottom of the card. */
  footer?: ReactNode;
  failed?: boolean;
  /** The server is off: the wallpaper goes grey and dark. */
  dimmed?: boolean;
  wide?: boolean;
};

function StepDot({ state }: { state: StatusStep["state"] }) {
  if (state === "done") {
    return (
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[#16A34A] text-white">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M5 12l5 5 9-10" />
        </svg>
      </span>
    );
  }
  if (state === "now") {
    return (
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-fill">
        <span className="animate-homeio-spin size-3.5 rounded-full border-2 border-white border-t-transparent" />
      </span>
    );
  }
  return <span className="size-6 shrink-0 rounded-full border-2 border-surface-3" />;
}

export function StatusScreen({
  title,
  body,
  illustration = "homeio-box",
  steps,
  action,
  details,
  footer,
  failed = false,
  dimmed = false,
  wide = false,
}: StatusScreenProps) {
  const { wallpaper } = useResolvedWallpaper();
  const theme = useDomTheme();

  return (
    <div
      data-testid="status-screen"
      className="fixed inset-0 z-[600] overflow-hidden font-sans text-fg tabular-nums"
    >
      <div
        aria-hidden
        className="absolute inset-0 scale-[1.06] bg-bg bg-cover bg-center"
        style={{
          backgroundImage: `url('${resolveWallpaperSrc(wallpaper, theme)}')`,
          filter: dimmed ? "grayscale(1) brightness(0.55)" : undefined,
        }}
      />
      <div
        aria-hidden
        className={cn(
          "absolute inset-0 backdrop-blur-[40px] backdrop-saturate-[1.6]",
          dimmed ? "bg-[rgba(4,5,8,0.6)]" : "bg-scrim",
        )}
      />

      <div className="absolute inset-0 flex items-center justify-center p-4">
      <section
        role={failed ? "alert" : "status"}
        aria-label={title}
        className={cn(
          // Centred by the flex parent: homeio-in animates `translate`, which
          // would cancel a translate-based centring.
          "animate-homeio-in flex max-h-full w-full flex-col items-center gap-[18px] overflow-y-auto rounded-[32px] border border-window-edge bg-glass-strong px-9 pt-9 pb-[30px] text-center shadow-[var(--shadow-panel)] backdrop-blur-[40px] backdrop-saturate-[1.8]",
          wide ? "max-w-[720px]" : "max-w-[560px]",
        )}
      >
        <span className="relative">
          <HomeioIcon
            name={illustration}
            size={96}
            className={cn(!failed && !dimmed && "animate-homeio-float", dimmed && "grayscale-[0.2]")}
          />
          {failed ? (
            <span
              aria-hidden
              className="absolute -right-1.5 -bottom-1.5 flex size-[30px] items-center justify-center rounded-full border-[3px] border-surface bg-warn text-[15px] font-black text-white"
            >
              !
            </span>
          ) : null}
        </span>
        <div className="flex flex-col gap-1.5">
          <h1 className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">{title}</h1>
          <p className="text-[15px] font-medium text-fg-2">{body}</p>
        </div>

        {steps && steps.length > 0 ? (
          <ol className="mt-1 flex flex-col gap-1 self-stretch rounded-[20px] bg-bg px-4 py-3.5 text-left">
            {steps.map((step) => (
              <li key={step.label} className="flex h-[38px] items-center gap-3">
                <StepDot state={step.state} />
                <span
                  className={cn(
                    "flex-1 text-[15px]",
                    step.state === "now" ? "font-extrabold" : "font-semibold",
                    step.state === "later" && "text-fg-2",
                  )}
                >
                  {step.label}
                </span>
                {step.detail ? <span className="text-[13px] font-semibold text-fg-2">{step.detail}</span> : null}
              </li>
            ))}
          </ol>
        ) : null}

        {action}
        {details}
        {footer ? <p className="text-[13px] font-semibold text-fg-2">{footer}</p> : null}
      </section>
      </div>
    </div>
  );
}
