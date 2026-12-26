"use client";

import { AppTile, HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useDesktopPreferences } from "@/hooks/useDesktopPreferences";
import { formatShortTime } from "@/lib/desktop/clock-format";
import { cn } from "@/lib/utils";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { useEffect, useRef, useState } from "react";

// The split floating taskbar from the canvas: apps in a centre island, clock,
// notifications and server status in an island on the right.

export type TaskbarPanel = "launcher" | "calendar" | "notifications";

export type TaskbarWindow = {
  id: string;
  title: string;
  icon: HomeioIconName;
  /** An app's own logo, shown on a white tile like in the launcher. */
  logoUrl?: string | null;
  /** Open (minimized or not). */
  running: boolean;
  /** The top visible window. */
  active: boolean;
  /** Open but put away in the taskbar. */
  minimized: boolean;
};

type TaskbarProps = {
  pinned: TaskbarWindow[];
  /** Installed apps pinned from the launcher; a click opens the app. */
  apps?: TaskbarWindow[];
  /** Open windows that are not pinned, shown after a separator. */
  others: TaskbarWindow[];
  panel: TaskbarPanel | null;
  unreadCount: number;
  serverName: string;
  onTogglePanel: (panel: TaskbarPanel) => void;
  onWindowClick: (id: string) => void;
  onAppClick?: (appId: string) => void;
};

/** Beyond this many entries the centre island folds the rest into "+N". */
const MAX_VISIBLE = 9;

const ISLAND =
  "glass-bar pointer-events-auto flex h-[60px] shrink-0 items-center rounded-[22px] font-sans text-fg";


function useClock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 10_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function Separator() {
  return <span aria-hidden className="mx-1.5 h-7 w-px bg-hairline" />;
}

function TaskButton({ entry, onClick }: { entry: TaskbarWindow; onClick: () => void }) {
  const button = (
    <button
      type="button"
      aria-label={entry.minimized ? `${entry.title}, minimized` : entry.title}
      aria-pressed={entry.active}
      title={entry.minimized ? undefined : entry.title}
      onClick={onClick}
      className={cn(
        "relative flex size-[50px] shrink-0 items-center justify-center rounded-[15px] transition-colors duration-150",
        entry.active ? "bg-pressed" : "hover:bg-hover",
      )}
    >
      {entry.logoUrl ? (
        <AppTile src={entry.logoUrl} size={36} lift fallback={<HomeioIcon name={entry.icon} size={24} />} />
      ) : (
        <HomeioIcon name={entry.icon} size={36} lift />
      )}
      <span
        aria-hidden
        className={cn(
          "absolute bottom-0.5 h-1 rounded-full transition-[width,background-color] duration-200 ease-[var(--ease-open)]",
          entry.active ? "w-[18px] bg-accent-fill" : entry.running ? "w-[5px] bg-fg-3/60" : "w-0 bg-transparent",
        )}
      />
    </button>
  );
  if (!entry.minimized) return button;
  // "Stacked windows, minimized preview": hovering a put-away window says what it is.
  return (
    <TooltipPrimitive.Provider delayDuration={250}>
      <TooltipPrimitive.Root>
        <TooltipPrimitive.Trigger asChild>{button}</TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content
            side="top"
            sideOffset={14}
            className="homeio-anim-pop z-[720] flex w-[260px] flex-col gap-2.5 rounded-[20px] bg-surface p-3 font-sans text-sm font-extrabold text-fg shadow-[0_16px_40px_rgba(0,0,0,0.22)]"
          >
            <span className="flex items-center gap-2">
              <HomeioIcon name={entry.icon} size={22} />
              <span className="min-w-0 flex-1 truncate">{entry.title}</span>
              <span className="flex h-[22px] items-center rounded-full bg-surface-2 px-2 text-[11px] font-extrabold text-fg-2">
                Minimized
              </span>
            </span>
            <WindowPreview id={entry.id} />
            <TooltipPrimitive.Arrow width={16} height={8} className="fill-surface" />
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  );
}

const PREVIEW_WIDTH = 236;

/**
 * A minimized window stays mounted (only hidden), so its preview is a scaled
 * copy of what it shows right now, refreshed while the tooltip is open.
 */
function WindowPreview({ id }: { id: string }) {
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const copy = () => {
      const body = document.querySelector<HTMLElement>(`[data-window-id="${CSS.escape(id)}"] [data-window-body]`);
      if (!body || !frame.current || !body.offsetWidth) return;
      const clone = body.cloneNode(true) as HTMLElement;
      clone.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
      clone.removeAttribute("data-window-body");
      clone.setAttribute("inert", "");
      Object.assign(clone.style, {
        position: "absolute",
        left: "0",
        top: "0",
        margin: "0",
        width: `${body.offsetWidth}px`,
        height: `${body.offsetHeight}px`,
        transform: `scale(${PREVIEW_WIDTH / body.offsetWidth})`,
        transformOrigin: "top left",
        pointerEvents: "none",
      });
      frame.current.replaceChildren(clone);
    };
    copy();
    const timer = setInterval(copy, 1_000);
    return () => clearInterval(timer);
  }, [id]);
  return <div ref={frame} aria-hidden className="relative h-24 overflow-hidden rounded-[14px] bg-bg" />;
}

/** "Taskbar overflow, long names": the windows that don't fit, by name. */
function OverflowMenu({
  hidden,
  onWindowClick,
  onEdit,
}: {
  hidden: TaskbarWindow[];
  onWindowClick: (id: string) => void;
  onEdit: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${hidden.length} more windows`}
          className={cn(
            "flex h-[50px] min-w-[50px] shrink-0 items-center justify-center rounded-[15px] px-2.5 text-[15px] font-extrabold",
            open ? "bg-pressed" : "bg-hover",
          )}
        >
          +{hidden.length}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        sideOffset={14}
        role="menu"
        aria-label={`${hidden.length} more windows`}
        className="flex w-[300px] flex-col gap-0.5 border-0 bg-surface p-2.5 font-sans shadow-[0_16px_40px_rgba(0,0,0,0.22)] backdrop-blur-none"
      >
        <span className="flex justify-between px-2.5 pt-1 pb-2 text-[13px] font-extrabold text-fg-2">
          {hidden.length} more {hidden.length === 1 ? "window" : "windows"}
          {/* Pinning lives on each app's right-click in the launcher, so that is where this leads. */}
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onEdit();
            }}
            className="font-extrabold text-link hover:text-[var(--link-hover)]"
          >
            Edit taskbar
          </button>
        </span>
        {hidden.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onWindowClick(entry.id);
            }}
            className="flex h-[50px] min-w-0 items-center gap-3 rounded-[14px] px-2.5 text-left hover:bg-hover"
          >
            <HomeioIcon name={entry.icon} size={34} />
            <span className="min-w-0 flex-1 truncate text-sm font-bold">{entry.title}</span>
            <span
              aria-label={entry.minimized ? "Minimized" : "Open"}
              className={cn("size-2 shrink-0 rounded-full", entry.minimized ? "bg-fg-3/60" : "bg-ok")}
            />
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

export function Taskbar({
  pinned,
  apps = [],
  others,
  panel,
  unreadCount,
  serverName,
  onTogglePanel,
  onWindowClick,
  onAppClick,
}: TaskbarProps) {
  const now = useClock();
  const { timeFormat } = useDesktopPreferences().preferences;
  const rightIsland = useRef<HTMLDivElement>(null);
  const [rightWidth, setRightWidth] = useState(0);

  // The spacer on the left matches the right island, which is what centres
  // the apps island on the screen rather than in the space beside the clock.
  useEffect(() => {
    const node = rightIsland.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setRightWidth(node.offsetWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const overflow = Math.max(0, pinned.length + apps.length + others.length - MAX_VISIBLE);
  const visibleOthers = overflow > 0 ? others.slice(0, Math.max(0, others.length - overflow)) : others;
  const hidden = overflow > 0 ? others.slice(visibleOthers.length) : [];

  const panelButton = (active: boolean) =>
    cn(
      "flex items-center justify-center rounded-[15px] transition-colors duration-150",
      active ? "bg-accent-fill text-white" : "text-fg hover:bg-hover",
    );

  return (
    // Three flex items: a spacer as wide as the right island, the apps island
    // centred in what is left, then the right island. On a wide screen that
    // centres the apps on the screen; when space runs out the spacer shrinks
    // first, then the apps scroll, so the right island always stays on screen.
    <div className="pointer-events-none absolute inset-x-3 bottom-3 z-[350] flex h-[60px] items-end gap-3">
      <span aria-hidden className="min-w-0 shrink-[999]" style={{ flexBasis: rightWidth }} />
      <div className="flex min-w-0 flex-auto justify-center">
      <nav
        aria-label="Apps"
        data-tour="taskbar"
        className={cn(ISLAND, "max-w-full gap-1 overflow-x-auto px-2")}
      >
        <button
          type="button"
          aria-label="All apps"
          aria-expanded={panel === "launcher"}
          data-tour="launcher"
          onClick={() => onTogglePanel("launcher")}
          className={cn(panelButton(panel === "launcher"), "size-[46px] shrink-0")}
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
            <rect x="3" y="3" width="7.5" height="7.5" rx="2.5" />
            <rect x="13.5" y="3" width="7.5" height="7.5" rx="2.5" />
            <rect x="3" y="13.5" width="7.5" height="7.5" rx="2.5" />
            <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2.5" />
          </svg>
        </button>
        <Separator />
        {pinned.map((entry) => (
          <TaskButton key={entry.id} entry={entry} onClick={() => onWindowClick(entry.id)} />
        ))}
        {apps.length > 0 || visibleOthers.length > 0 || hidden.length > 0 ? <Separator /> : null}
        {apps.map((entry) => (
          <TaskButton key={`app:${entry.id}`} entry={entry} onClick={() => onAppClick?.(entry.id)} />
        ))}
        {visibleOthers.map((entry) => (
          <TaskButton key={entry.id} entry={entry} onClick={() => onWindowClick(entry.id)} />
        ))}
        {hidden.length > 0 ? <OverflowMenu hidden={hidden} onWindowClick={onWindowClick} onEdit={() => onTogglePanel("launcher")} /> : null}
      </nav>
      </div>

      <div
        ref={rightIsland}
        role="group"
        aria-label="Clock and server"
        className={cn(ISLAND, "gap-1.5 px-2 tabular-nums")}
      >
        <button
          type="button"
          aria-label="Calendar and weather"
          aria-expanded={panel === "calendar"}
          data-tour="clock"
          onClick={() => onTogglePanel("calendar")}
          className={cn(panelButton(panel === "calendar"), "h-12 flex-col items-start px-2.5 leading-[1.1] max-sm:hidden")}
        >
          <span className="text-[19px] font-extrabold tracking-[-0.01em]">
            {now ? formatShortTime(now, timeFormat) : "--:--"}
          </span>
          <span className={cn("text-xs font-semibold", panel === "calendar" ? "text-white/85" : "text-fg-2")}>
            {now ? now.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : ""}
          </span>
        </button>
        {/* A phone shows the time itself: its width goes to the apps. */}
        <span className="contents max-sm:hidden">
          <Separator />
        </span>
        <button
          type="button"
          aria-label={`Server ${serverName}, notifications and quick settings${unreadCount > 0 ? `, ${unreadCount} new` : ""}`}
          aria-expanded={panel === "notifications"}
          data-tour="notifications"
          onClick={() => onTogglePanel("notifications")}
          className={cn(panelButton(panel === "notifications"), "relative size-11")}
        >
          {/* Two switches, like the Control Center glyph on a Mac: one button for the server's state, alerts and switches. */}
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
            <rect x="2.5" y="3.5" width="19" height="7" rx="3.5" />
            <rect x="2.5" y="13.5" width="19" height="7" rx="3.5" />
            {/* The first switch's knob is the server's state. */}
            <circle cx="17.5" cy="7" r="2" fill="#22C55E" stroke="none" />
            <circle cx="6.5" cy="17" r="2" fill="currentColor" stroke="none" />
          </svg>
          {unreadCount > 0 ? (
            <span className="animate-homeio-in absolute top-1.5 right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full border-2 border-surface bg-danger px-1 text-[10px] font-extrabold text-white">
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          ) : null}
        </button>
      </div>
    </div>
  );
}
