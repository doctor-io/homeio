"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { cn } from "@/lib/utils";
import { useEffect, useRef, useState } from "react";

// The split floating taskbar from the canvas: apps in a centre island, clock,
// notifications and server status in an island on the right.

export type TaskbarPanel = "launcher" | "calendar" | "notifications";

export type TaskbarWindow = {
  id: string;
  title: string;
  icon: HomeioIconName;
  /** Open (minimized or not). */
  running: boolean;
  /** The top visible window. */
  active: boolean;
};

type TaskbarProps = {
  pinned: TaskbarWindow[];
  /** Open windows that are not pinned, shown after a separator. */
  others: TaskbarWindow[];
  panel: TaskbarPanel | null;
  unreadCount: number;
  serverName: string;
  onTogglePanel: (panel: TaskbarPanel) => void;
  onWindowClick: (id: string) => void;
  onServerClick: () => void;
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
  return (
    <button
      type="button"
      aria-label={entry.title}
      aria-pressed={entry.active}
      title={entry.title}
      onClick={onClick}
      className={cn(
        "relative flex size-[50px] shrink-0 items-center justify-center rounded-[15px] transition-colors duration-150",
        entry.active ? "bg-pressed" : "hover:bg-hover",
      )}
    >
      <HomeioIcon name={entry.icon} size={36} lift />
      <span
        aria-hidden
        className={cn(
          "absolute bottom-0.5 h-1 rounded-full transition-[width,background-color] duration-200 ease-[var(--ease-open)]",
          entry.active ? "w-[18px] bg-accent-fill" : entry.running ? "w-[5px] bg-fg-3/60" : "w-0 bg-transparent",
        )}
      />
    </button>
  );
}

export function Taskbar({
  pinned,
  others,
  panel,
  unreadCount,
  serverName,
  onTogglePanel,
  onWindowClick,
  onServerClick,
}: TaskbarProps) {
  const now = useClock();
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
  const overflow = Math.max(0, pinned.length + others.length - MAX_VISIBLE);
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
    // first, so the two islands never overlap.
    <div className="pointer-events-none absolute inset-x-3 bottom-3 z-[350] flex h-[60px] items-end gap-3">
      <span aria-hidden className="min-w-0 shrink" style={{ flexBasis: rightWidth }} />
      <div className="flex flex-1 justify-center">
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
        {visibleOthers.length > 0 || hidden.length > 0 ? <Separator /> : null}
        {visibleOthers.map((entry) => (
          <TaskButton key={entry.id} entry={entry} onClick={() => onWindowClick(entry.id)} />
        ))}
        {hidden.length > 0 ? (
          <button
            type="button"
            aria-label={`${hidden.length} more windows`}
            title={hidden.map((entry) => entry.title).join(", ")}
            onClick={() => onWindowClick(hidden[0].id)}
            className="flex h-[50px] min-w-[50px] items-center justify-center rounded-[15px] bg-hover px-2.5 text-[15px] font-extrabold"
          >
            +{hidden.length}
          </button>
        ) : null}
      </nav>
      </div>

      <div
        ref={rightIsland}
        role="group"
        aria-label="Clock, notifications and server"
        className={cn(ISLAND, "gap-1.5 px-2 tabular-nums")}
      >
        <button
          type="button"
          aria-label="Calendar and weather"
          aria-expanded={panel === "calendar"}
          data-tour="clock"
          onClick={() => onTogglePanel("calendar")}
          className={cn(panelButton(panel === "calendar"), "h-12 flex-col items-start px-2.5 leading-[1.1]")}
        >
          <span className="text-[19px] font-extrabold tracking-[-0.01em]">
            {now ? now.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "--:--"}
          </span>
          <span className={cn("text-xs font-semibold", panel === "calendar" ? "text-white/85" : "text-fg-2")}>
            {now ? now.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : ""}
          </span>
        </button>
        <Separator />
        <button
          type="button"
          aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} new` : "Notifications"}
          aria-expanded={panel === "notifications"}
          data-tour="notifications"
          onClick={() => onTogglePanel("notifications")}
          className={cn(panelButton(panel === "notifications"), "relative size-11")}
        >
          <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z" />
            <path d="M10 20.5a2 2 0 0 0 4 0" />
          </svg>
          {unreadCount > 0 ? (
            <span className="animate-homeio-in absolute top-1.5 right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full border-2 border-surface bg-danger px-1 text-[10px] font-extrabold text-white">
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          aria-label={`Server ${serverName}, online`}
          onClick={onServerClick}
          className="flex h-11 items-center gap-2 rounded-[15px] px-2.5 text-sm font-bold hover:bg-hover"
        >
          <span className="animate-homeio-pulse size-[9px] rounded-full bg-ok shadow-[0_0_0_3px_rgba(34,197,94,0.2)]" />
          <span className="hidden max-w-32 truncate lg:inline">{serverName}</span>
        </button>
      </div>
    </div>
  );
}
