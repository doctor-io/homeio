"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

/**
 * Stops point at the interface itself rather than a mock of it. A simulated
 * tour is a second copy of every screen to keep in step with the real one, and
 * it drifts silently — this cannot, because it highlights what is on screen.
 */
type Stop = {
  id: string;
  /** Queried at display time; a stop whose anchor is absent is skipped. */
  selector: string;
  title: string;
  body: string;
};

const STOPS: Stop[] = [
  {
    id: "apps",
    selector: "[data-tour='launcher']",
    title: "Everything running, in one place",
    body: "All your apps open from here, or press the Super key anywhere. Containers Homeio did not install show up too.",
  },
  {
    id: "app-store",
    selector: "[aria-label='App Store']",
    title: "Install from the store",
    body: "A catalog of ready-to-run apps, plus any CasaOS-compatible store you point Homeio at. Or paste your own compose file.",
  },
  {
    id: "files",
    selector: "[aria-label='Files']",
    title: "Your files, not someone else's",
    body: "Browse, upload and share what is on the server. Network shares and Google Drive plug in here too.",
  },
  {
    id: "settings",
    selector: "[aria-label='Settings']",
    title: "The rest lives in Settings",
    body: "Remote access, backups, scheduled tasks and your account. Anything setup skipped is waiting there.",
  },
];

type Placement = { top: number; left: number } | null;

const EDGE_MARGIN = 16;

/** Against the account, not the browser: a second device is the same person. */
async function recordSeen() {
  try {
    await fetch("/api/v1/system/tour", { method: "POST" });
  } catch {
    // Worst case it is offered again on the next load.
  }
}

export function useDesktopTour({
  hasSeenTour,
  isReady,
  suppressed = false,
}: {
  hasSeenTour: boolean;
  isReady: boolean;
  /**
   * Something the operator opened on purpose is on screen (Settings, e.g. HA
   * Approve). The tour is a full-screen overlay: landing on top of that
   * blocks the very button they came for, so it defers instead — it is not
   * dismissed and not recorded as seen, and it is offered again once the
   * suppression lifts.
   */
  suppressed?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!isReady || hasSeenTour || dismissed || suppressed) return;
    // Let the desktop land first. Arriving on top of it turns the tour into
    // something to dismiss rather than read.
    const timer = window.setTimeout(() => setIsOpen(true), 1800);
    return () => window.clearTimeout(timer);
  }, [dismissed, hasSeenTour, isReady, suppressed]);

  useEffect(() => {
    // Settings opened over an already-open tour: get out of the way now.
    // Clearing isOpen (not dismissed) lets the effect above re-offer it
    // after Settings closes.
    if (suppressed) setIsOpen(false);
  }, [suppressed]);

  return {
    isOpen: isOpen && !suppressed,
    start: useCallback(() => {
      if (!suppressed) setIsOpen(true);
    }, [suppressed]),
    close: useCallback(() => {
      setDismissed(true);
      setIsOpen(false);
    }, []),
  };
}

export function DesktopTour({
  open,
  onClose,
  suppressed = false,
}: {
  open: boolean;
  onClose: () => void;
  /** Render no overlay at all, whatever `open` says (see useDesktopTour). */
  suppressed?: boolean;
}) {
  // Suppressed means fully inert: no overlay, and no keyboard listener
  // either — Enter/Escape in Settings must not advance or finish a tour
  // nobody can see (and record it as seen).
  const active = open && !suppressed;
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const [bubbleHeight, setBubbleHeight] = useState(0);

  const visibleStops = useMemo(() => {
    if (!active || typeof document === "undefined") return STOPS;
    return STOPS.filter((stop) => document.querySelector(stop.selector));
  }, [active]);

  const stop = visibleStops[index];

  const finish = useCallback(() => {
    void recordSeen();
    setIndex(0);
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!active || !stop) return;

    function measure() {
      const target = document.querySelector(stop!.selector);
      setRect(target ? target.getBoundingClientRect() : null);
    }

    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [active, stop]);

  useLayoutEffect(() => {
    if (!active) return;
    setBubbleHeight(bubbleRef.current?.offsetHeight ?? 0);
  }, [active, index, rect]);

  useEffect(() => {
    if (!active) return;

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") finish();
      else if (event.key === "ArrowRight" || event.key === "Enter") {
        setIndex((current) => {
          if (current + 1 >= visibleStops.length) {
            finish();
            return current;
          }
          return current + 1;
        });
      } else if (event.key === "ArrowLeft") {
        setIndex((current) => Math.max(0, current - 1));
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, finish, visibleStops.length]);

  if (!active || !stop || visibleStops.length === 0) return null;

  // A large anchor — the app grid fills the screen — has both edges close to
  // the viewport's, so "above or below it" is not enough: the bubble has to be
  // clamped into view or it renders half off-screen.
  const placement: Placement = rect
    ? (() => {
        const height = bubbleHeight || 160;
        const viewport = window.innerHeight;

        const above = rect.top - EDGE_MARGIN - height;
        const below = rect.bottom + EDGE_MARGIN;

        const top =
          above >= EDGE_MARGIN
            ? above
            : below + height <= viewport - EDGE_MARGIN
              ? below
              : Math.max(EDGE_MARGIN, viewport - height - EDGE_MARGIN);

        return {
          top,
          left: Math.min(
            Math.max(rect.left + rect.width / 2, 180),
            window.innerWidth - 180,
          ),
        };
      })()
    : null;

  const isLast = index === visibleStops.length - 1;

  return (
    <div className="fixed inset-0 z-[400]" data-testid="desktop-tour">
      {/* Dim everything but the anchor. Clicking away leaves, like any overlay. */}
      <button
        type="button"
        aria-label="Close tour"
        onClick={finish}
        className="absolute inset-0 cursor-default"
      />

      {rect && (
        <div
          aria-hidden="true"
          data-testid="tour-spotlight"
          className="pointer-events-none absolute rounded-[18px] ring-2 ring-white/80 transition-all duration-300 ease-[var(--ease-open)]"
          style={{
            top: rect.top - 6,
            left: rect.left - 6,
            width: rect.width + 12,
            height: rect.height + 12,
            boxShadow: "0 0 0 9999px rgba(17,19,24,0.45)",
          }}
        />
      )}

      <div
        ref={bubbleRef}
        data-testid="tour-bubble"
        className="desktop-tour-bubble absolute w-[320px] rounded-[22px] bg-surface p-[18px] text-left font-sans text-fg shadow-[var(--shadow-panel)]"
        style={
          placement
            ? { top: placement.top, left: placement.left, transform: "translateX(-50%)" }
            : { top: "50%", left: "50%", transform: "translate(-50%, -50%)" }
        }
      >
        <p className="text-base font-extrabold">{stop.title}</p>
        <p className="mt-1 text-sm leading-relaxed font-medium text-fg-2">{stop.body}</p>

        <div className="mt-4 flex items-center justify-between gap-3">
          <div className="flex gap-1.5" aria-hidden="true">
            {visibleStops.map((entry, position) => (
              <span
                key={entry.id}
                className={`h-[3px] rounded-full transition-all duration-300 ${
                  position === index ? "w-4 bg-accent-fill" : "w-2.5 bg-surface-3"
                }`}
              />
            ))}
          </div>

          <div className="flex items-center gap-3">
            {/* Leaving is as easy as continuing: a tour you cannot escape is
                one people learn to fear rather than read. */}
            <button
              type="button"
              onClick={finish}
              className="cursor-pointer text-sm font-bold text-fg-2 hover:text-fg"
            >
              Skip
            </button>
            <button
              type="button"
              onClick={() => (isLast ? finish() : setIndex(index + 1))}
              className="h-[34px] cursor-pointer rounded-full bg-accent-fill px-4 text-[13px] font-extrabold text-white hover:bg-accent-hover"
            >
              {isLast ? "Done" : "Next"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
