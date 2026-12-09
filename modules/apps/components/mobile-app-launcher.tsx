"use client";

import { MoreHorizontal } from "@/components/icons/platform-icons";
import {
  ArrowClockwise16Filled,
  Dismiss16Filled,
  GridRegular,
  HeartBroken16Filled,
  Important16Filled,
  ListRegular,
  Pause16Filled,
} from "@fluentui/react-icons";
import { getAppVisualState, type AppItem, type AppStatusMark } from "@/modules/apps/components/app-grid-presenters";
import { haptic } from "@/lib/client/native";
import { withViewTransition } from "@/lib/client/motion";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from "react";

type Props = {
  activeAppId: string | null;
  apps: AppItem[];
  isAppsError: boolean;
  isAppsLoading: boolean;
  onAppContextMenu: (event: MouseEvent, app: AppItem) => void;
  onBrowseStore?: () => void;
  onOpenApp: (app: AppItem) => void;
};

const VIEW_KEY = "homeio.mobile-launcher.view.v1";

export function MobileAppLauncher({ activeAppId, apps, isAppsError, isAppsLoading, onAppContextMenu, onBrowseStore, onOpenApp }: Props) {
  const [view, setView] = useState<"grid" | "list">("grid");
  const [size, setSize] = useState({ columns: 4, rows: 3 });
  const [pageAnchor, setPageAnchor] = useState(0);
  const areaRef = useRef<HTMLDivElement>(null);
  const pagerRef = useRef<HTMLDivElement>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    try {
      if (localStorage.getItem(VIEW_KEY) === "list") setView("list");
    } catch {
      // Keep the default when storage is unavailable.
    }
  }, []);

  useEffect(() => {
    const element = areaRef.current;
    if (!element || view !== "grid" || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (!width || !height) return;
      // A column holds a tile and its one-line label, so the minimum comes from
      // the tile size the layout uses (larger on a tablet).
      const minColumn = Number.parseFloat(getComputedStyle(element).getPropertyValue("--mobile-grid-min-col")) || 86;
      const columns = width >= 432 ? Math.max(4, Math.min(8, Math.floor(width / minColumn))) : Math.max(2, Math.min(4, Math.floor(width / 66)));
      const minRowHeight = Number.parseFloat(getComputedStyle(element).getPropertyValue("--mobile-grid-min-row")) || 108;
      const rows = Math.max(1, Math.min(height >= 656 ? 6 : 5, Math.floor(height / minRowHeight)));
      setSize((previous) => previous.columns === columns && previous.rows === rows
        ? previous
        : { columns, rows });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [view, apps.length, isAppsLoading, isAppsError]);

  // Line the widgets and the status row up with the icon columns, as on iOS:
  // tell the springboard how far the first tile sits from the grid's edge.
  useLayoutEffect(() => {
    const area = areaRef.current;
    const board = area?.closest<HTMLElement>(".springboard");
    if (!area || !board) return;
    const tile = area.querySelector<HTMLElement>(".springboard-tile");
    if (!tile || view !== "grid") {
      board.style.removeProperty("--springboard-grid-inset");
      return;
    }
    const inset = Math.max(0, (area.clientWidth / size.columns - tile.offsetWidth) / 2);
    board.style.setProperty("--springboard-grid-inset", `${inset}px`);
    return () => { board.style.removeProperty("--springboard-grid-inset"); };
  }, [size.columns, view, apps.length]);

  const capacity = size.columns * size.rows;
  const firstCapacity = capacity;
  const pageCount = 1 + Math.ceil(Math.max(0, apps.length - firstCapacity) / capacity);
  const currentPage = pageAnchor < firstCapacity
    ? 0
    : Math.min(pageCount - 1, 1 + Math.floor((pageAnchor - firstCapacity) / capacity));
  const pageStart = currentPage === 0 ? 0 : firstCapacity + (currentPage - 1) * capacity;
  const pageSize = currentPage === 0 ? firstCapacity : capacity;

  function goToPage(next: number) {
    if (next === currentPage) return;
    haptic("selection");
    // The next page slides in from the side it comes from, as on iOS.
    withViewTransition(next > currentPage ? "page-next" : "page-prev", () => {
      setPageAnchor(next === 0 ? 0 : firstCapacity + (next - 1) * capacity);
    });
  }

  useEffect(() => {
    pagerRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [currentPage, pageCount, view]);
  function chooseView(next: "grid" | "list") {
    if (next !== view) haptic("selection");
    setView(next);
    setPageAnchor(0);
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* Keep the choice for this session. */ }
  }
  function startSwipe(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === "touch") swipe.current = { x: event.clientX, y: event.clientY };
  }
  function endSwipe(event: PointerEvent<HTMLDivElement>) {
    const start = swipe.current;
    swipe.current = null;
    if (!start || view !== "grid") return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) {
      goToPage(Math.max(0, Math.min(pageCount - 1, currentPage + (dx < 0 ? 1 : -1))));
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-[var(--mobile-home-width)] min-h-0 flex-1 flex-col">
      {isAppsLoading && apps.length === 0 ? (
        <p role="status" className="springboard-label py-4 text-sm">Loading apps…</p>
      ) : isAppsError && apps.length === 0 ? (
        <p role="alert" className="springboard-label py-4 text-sm">Could not load apps. Check your connection and try again.</p>
      ) : apps.length === 0 ? (
        <div className="py-5 text-sm">
          <p className="springboard-label">No apps installed yet.</p>
          {onBrowseStore && <button type="button" onClick={onBrowseStore} className="mt-3 min-h-11 rounded-lg bg-primary px-4 font-medium text-primary-foreground focus-visible:ring-2 focus-visible:ring-primary">Browse Store</button>}
        </div>
      ) : view === "list" ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-[var(--system-radius-panel)] border border-[var(--mobile-divider)] bg-[var(--mobile-panel)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <ul className="divide-y divide-[var(--mobile-divider)] px-3">
            {apps.map((app) => <MobileApp key={app.id} app={app} list active={activeAppId === app.id} onOpenApp={onOpenApp} onAppContextMenu={onAppContextMenu} />)}
          </ul>
        </div>
      ) : (
        <>
          <div ref={areaRef} className="min-h-0 flex-1 overflow-hidden [touch-action:pan-y]" onPointerDown={startSwipe} onPointerUp={endSwipe} onPointerCancel={() => { swipe.current = null; }}>
            <ul aria-label="Apps" className="springboard-page grid h-full content-start" style={{ gridTemplateColumns: `repeat(${size.columns}, minmax(0, 1fr))`, gridAutoRows: `minmax(0, min(${100 / size.rows}%, 7.75rem))` }}>
              {apps.slice(pageStart, pageStart + pageSize).map((app, index) => (
                <MobileApp key={app.id} index={index} app={app} active={activeAppId === app.id} onOpenApp={onOpenApp} onAppContextMenu={onAppContextMenu} />
              ))}
            </ul>
          </div>
        </>
      )}
      {!isAppsLoading && !isAppsError && apps.length > 0 && (
        <div className="launcher-controls flex h-[var(--mobile-launcher-controls)] shrink-0 items-center justify-center" aria-label="Launcher controls">
          <div className="launcher-toolbar mobile-glass flex max-w-full items-center gap-0.5 rounded-full p-0.5">
          {view === "grid" && pageCount > 1 && (
            <div ref={pagerRef} className="flex max-w-full snap-x items-center overflow-x-auto overscroll-x-contain rounded-full [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="group" aria-label="App pages">
              {Array.from({ length: pageCount }, (_, index) => (
                <button key={index} type="button" aria-label={`App page ${index + 1}`} aria-current={index === currentPage ? "page" : undefined} onClick={() => goToPage(index)} className="flex size-11 shrink-0 snap-center items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-primary">
                  <span aria-hidden="true" className={`size-1.5 rounded-full ${index === currentPage ? "bg-white shadow-[0_0_3px_rgb(0_0_0/0.5)]" : "bg-white/45 shadow-[0_0_3px_rgb(0_0_0/0.35)]"}`} />
                </button>
              ))}
            </div>
          )}
          <div role="group" aria-label="App view" className="flex rounded-full">
            {(["grid", "list"] as const).map((option) => (
              <button key={option} type="button" aria-label={option === "grid" ? "Grid" : "List"} aria-pressed={view === option} onClick={() => chooseView(option)} className={`flex size-11 cursor-pointer items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-primary ${view === option ? "bg-primary/14 text-[var(--mobile-accent-text)] shadow-sm" : "text-foreground/75"}`}>
                {option === "grid" ? <GridRegular aria-hidden="true" className="size-[1.1rem]" /> : <ListRegular aria-hidden="true" className="size-[1.1rem]" />}
              </button>
            ))}
          </div>
          </div>
        </div>
      )}
    </div>
  );
}

function MobileApp({ app, active, index = 0, list = false, onOpenApp, onAppContextMenu }: { app: AppItem; active: boolean; index?: number; list?: boolean; onOpenApp: Props["onOpenApp"]; onAppContextMenu: Props["onAppContextMenu"] }) {
  const [imageFailed, setImageFailed] = useState(false);
  const fullBleed = useFullBleedLogo(app.logoUrl ?? null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const held = useRef(false);
  const visual = getAppVisualState(app);
  function cancelHold() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }
  useEffect(() => () => cancelHold(), []);
  function pointerDown(event: PointerEvent<HTMLButtonElement>) {
    cancelHold();
    held.current = false;
    suppressClick.current = false;
    if (event.pointerType !== "touch" || event.isPrimary === false) return;
    touch.current = { x: event.clientX, y: event.clientY };
    timer.current = setTimeout(() => {
      held.current = true;
      suppressClick.current = true;
      haptic("medium");
      onAppContextMenu(event, app);
    }, 500);
  }
  function pointerMove(event: PointerEvent<HTMLButtonElement>) {
    if (touch.current && Math.hypot(event.clientX - touch.current.x, event.clientY - touch.current.y) > 10) {
      cancelHold();
      suppressClick.current = true;
    }
  }
  const icon = <span className={`relative flex shrink-0 ${list ? "size-11" : "size-[var(--mobile-app-tile)] springboard-tile-shadow"}`}>
    <span className={`springboard-tile squircle-tile size-full ${app.logoUrl && !imageFailed ? "" : `${app.bgColor} ${app.color}`}`}>
      {app.logoUrl && !imageFailed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={app.logoUrl} alt="" width={64} height={64} className={`${fullBleed ? "size-full object-cover" : "size-[74%] object-contain"} ${visual.imageClass}`} onError={() => setImageFailed(true)} />) : <app.icon className={`size-[55%] ${visual.imageClass}`} aria-hidden="true" />}
    </span>
    {visual.mark ? <StatusMark mark={visual.mark} /> : null}
    {app.status === "unmanaged" || visual.ringClass.includes("dashed") ? <span aria-hidden="true" className="springboard-dashed squircle" /> : null}
  </span>;
  return (
    <li className={list ? "flex min-w-0 items-center" : "springboard-app relative flex min-w-0 flex-col items-center justify-start px-0.5"} style={list ? undefined : { "--i": index } as CSSProperties}>
      <button
        type="button"
        aria-label={`Open ${app.name} (${visual.title})`}
        data-app-status={app.status}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={() => { cancelHold(); touch.current = null; }}
        onPointerCancel={() => { cancelHold(); touch.current = null; suppressClick.current = true; }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          cancelHold();
          if (held.current) return;
          if (touch.current) {
            suppressClick.current = true;
            held.current = true;
          }
          onAppContextMenu(event, app);
        }}
        onClick={(event) => {
          if (suppressClick.current) {
            event.stopPropagation();
            suppressClick.current = false;
            return;
          }
          onOpenApp(app);
        }}
        className={`cursor-pointer select-none [-webkit-touch-callout:none] focus-visible:outline-2 focus-visible:outline-primary ${list ? "flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-xl py-1.5 text-left active:bg-foreground/5" : "flex h-full w-full min-w-0 flex-col items-center gap-[var(--mobile-app-gap)] rounded-2xl px-0.5 pt-[var(--mobile-app-inset)] active:opacity-75"}`}
      >
        {icon}
        <span className={list ? "min-w-0 flex-1" : "w-full min-w-0 text-center"}>
          <span className={list ? "block [overflow-wrap:anywhere] text-sm font-medium text-foreground" : "springboard-label block truncate text-[length:var(--mobile-app-label)] font-medium leading-tight"}>{app.name}</span>
          {list && <span className="block text-xs text-muted-foreground">{visual.title}{app.updateAvailable && app.status === "running" ? " · Update available" : ""}</span>}
        </span>
      </button>
      <button
        type="button"
        aria-label={`Actions for ${app.name}`}
        aria-expanded={active}
        onClick={(event) => { event.stopPropagation(); onAppContextMenu(event, app); }}
        className={`${list ? "size-11 shrink-0" : "sr-only focus-visible:not-sr-only focus-visible:absolute focus-visible:right-0 focus-visible:top-0 focus-visible:size-11 focus-visible:bg-[var(--mobile-panel)]"} flex items-center justify-center rounded-lg text-muted-foreground hover:bg-foreground/10 focus-visible:outline-2 focus-visible:outline-primary`}
      >
        <MoreHorizontal className="size-4 opacity-75 brightness-0 dark:invert" aria-hidden="true" />
      </button>
    </li>
  );
}

const MARKS: Record<AppStatusMark, { tone: "amber" | "red" | "neutral"; Glyph: typeof Important16Filled; spin?: boolean }> = {
  warning: { tone: "amber", Glyph: Important16Filled },
  unhealthy: { tone: "red", Glyph: HeartBroken16Filled },
  crashed: { tone: "red", Glyph: Dismiss16Filled },
  restarting: { tone: "neutral", Glyph: ArrowClockwise16Filled, spin: true },
  processing: { tone: "neutral", Glyph: ArrowClockwise16Filled, spin: true },
  paused: { tone: "neutral", Glyph: Pause16Filled },
};

/** A filled glyph on a coloured disc at the icon's corner, like an iOS badge. */
function StatusMark({ mark }: { mark: AppStatusMark }) {
  const { tone, Glyph, spin } = MARKS[mark];
  return (
    <span aria-hidden="true" data-status-mark={mark} className="springboard-status-mark" data-tone={tone}>
      <Glyph className={spin ? "motion-safe:animate-spin" : undefined} />
    </span>
  );
}

const fullBleedCache = new Map<string, boolean>();

/**
 * Whether a logo is already a filled square (opaque corners, like Home
 * Assistant's or qBittorrent's), so it should fill the tile instead of sitting
 * as a small square inside it. Probed on a separate CORS image, so a logo
 * served without CORS still shows and simply keeps the padded look.
 */
function useFullBleedLogo(url: string | null) {
  const [fullBleed, setFullBleed] = useState(() => (url ? fullBleedCache.get(url) ?? false : false));
  useEffect(() => {
    if (!url) {
      setFullBleed(false);
      return;
    }
    const cached = fullBleedCache.get(url);
    if (cached !== undefined) {
      setFullBleed(cached);
      return;
    }
    // Unknown until probed: the padded look is the safe default.
    setFullBleed(false);
    if (typeof document === "undefined") return;
    let cancelled = false;
    const probe = new Image();
    probe.crossOrigin = "anonymous";
    probe.onload = () => {
      let opaque = false;
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 16;
        canvas.height = 16;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (context) {
          context.drawImage(probe, 0, 0, 16, 16);
          const { data } = context.getImageData(0, 0, 16, 16);
          // A coloured square (Home Assistant's blue) fills the tile like an
          // iOS icon. Opaque white corners are a logo on a white card
          // (MySpeed), which keeps the padded look on the white tile.
          const corner = (x: number, y: number) => data.slice((y * 16 + x) * 4, (y * 16 + x) * 4 + 4);
          const corners = [corner(2, 2), corner(13, 2), corner(2, 13), corner(13, 13)];
          const isOpaque = corners.every((pixel) => pixel[3] > 240);
          const isWhite = corners.every((pixel) => pixel[0] > 230 && pixel[1] > 230 && pixel[2] > 230);
          opaque = isOpaque && !isWhite;
        }
      } catch {
        opaque = false;
      }
      fullBleedCache.set(url, opaque);
      if (!cancelled) setFullBleed(opaque);
    };
    probe.src = url;
    return () => { cancelled = true; };
  }, [url]);
  return fullBleed;
}
