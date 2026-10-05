"use client";

import { useEffect, useRef } from "react";
import { useUpdateLog } from "@/modules/shell/hooks/useUpdateLog";

type UpdateLogPaneProps = {
  /** Poll only while the update is actually under way. */
  enabled: boolean;
};

/**
 * A read-only view of what the updater is doing, for the wait that used to be
 * a spinner and a sentence. Read-only on purpose: nothing here is a control,
 * and an update is not something to offer people buttons in the middle of.
 */
export function UpdateLogPane({ enabled }: UpdateLogPaneProps) {
  const { lines, available, unavailableReason, isLoading } = useUpdateLog(enabled);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);

  // Follow the tail, but stop following the moment someone scrolls up to read
  // something — yanking them back to the bottom on the next poll would make
  // the log unreadable exactly when they are trying to read it.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !pinnedToBottomRef.current) return;
    scroller.scrollTop = scroller.scrollHeight;
  }, [lines]);

  if (!enabled) return null;

  if (!available) {
    return (
      <p className="mx-auto max-w-md text-[13px] font-semibold text-fg-2">
        {unavailableReason}
      </p>
    );
  }

  return (
    // A dark terminal card in both themes, as on the "Update failed" board.
    <div className="w-full overflow-hidden rounded-[18px] border border-white/8 bg-[#1b1c22] text-left dark:bg-[#0e0f12]">
      <div className="flex h-[42px] items-center px-4 text-sm font-bold text-[#d8dbe0]">
        Updater output
      </div>
      <div
        ref={scrollerRef}
        onScroll={(event) => {
          const el = event.currentTarget;
          pinnedToBottomRef.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
        className="h-52 overflow-y-auto px-4 pb-4 font-mono text-xs leading-5 text-[#c9cdd4]"
        data-testid="update-log-pane"
        role="log"
        aria-live="polite"
        aria-label="Updater output"
      >
        {lines.length === 0 ? (
          <p className="text-[#a9aeb8]">
            {isLoading ? "Attaching to the updater…" : "Waiting for the updater to start…"}
          </p>
        ) : (
          lines.map((line, index) => (
            <div key={`${index}-${line}`} className="whitespace-pre-wrap break-words">
              {line}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
