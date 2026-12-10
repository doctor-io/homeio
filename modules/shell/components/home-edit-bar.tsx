"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import type { DesktopWidgetId } from "@/lib/desktop/appearance";
import { WIDGET_LABELS } from "@/modules/system/components/desktop-widgets";
import { Plus } from "@/components/icons/platform-icons";
import { useEffect, useState } from "react";

/**
 * The floating bar of "Edit home screen" (boards CDeskApps_edit, _drag, _add):
 * a hint, Add widget (the widgets taken off, offered back) and Done. Esc is Done.
 */
export function HomeEditBar({
  removed,
  onAdd,
  onDone,
}: {
  removed: DesktopWidgetId[];
  onAdd: (id: DesktopWidgetId) => void;
  onDone: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const open = adding && removed.length > 0;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (open) setAdding(false);
      else onDone();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onDone]);

  return (
    <>
      {open ? (
        <section
          role="dialog"
          aria-labelledby="add-widget-title"
          className="animate-homeio-in glass-panel absolute bottom-[182px] left-1/2 z-40 flex w-[380px] max-w-[calc(100vw-32px)] -translate-x-1/2 flex-col gap-3 rounded-[26px] p-[18px] font-sans text-fg"
        >
          <h2 id="add-widget-title" className="mx-1 text-base font-extrabold">
            Add a widget
          </h2>
          {removed.map((id) => (
            <div key={id} className="flex items-center gap-3 rounded-[18px] bg-hover px-3 py-2.5">
              <HomeioIcon name={WIDGET_LABELS[id].icon} size={32} />
              <span className="flex min-w-0 flex-1 flex-col gap-px">
                <span className="text-[15px] font-extrabold">{WIDGET_LABELS[id].label}</span>
                <span className="truncate text-[13px] font-semibold text-fg-2">{WIDGET_LABELS[id].hint}</span>
              </span>
              <button
                type="button"
                onClick={() => onAdd(id)}
                className="h-9 rounded-full bg-accent-fill px-4 text-sm font-extrabold text-white hover:brightness-110"
              >
                Add
              </button>
            </div>
          ))}
        </section>
      ) : null}
      <div
        role="toolbar"
        aria-label="Edit home screen"
        className="glass-panel absolute bottom-[108px] left-1/2 z-40 flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-2.5 rounded-full py-2 pr-2 pl-5 font-sans whitespace-nowrap text-fg"
      >
        <span className="mr-1.5 truncate text-sm font-bold text-fg-2">Drag icons and widgets to arrange them</span>
        <button
          type="button"
          aria-expanded={open}
          disabled={removed.length === 0}
          onClick={() => setAdding((value) => !value)}
          className="flex h-11 shrink-0 items-center gap-2 rounded-full bg-surface-2 px-[18px] text-[15px] font-bold disabled:opacity-50"
        >
          <Plus className="size-3.5" strokeWidth={2.6} /> Add widget
        </button>
        <button
          type="button"
          onClick={onDone}
          className="h-11 shrink-0 rounded-full bg-accent-fill px-[22px] text-[15px] font-extrabold text-white hover:brightness-110"
        >
          Done
        </button>
      </div>
    </>
  );
}
