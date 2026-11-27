"use client";

import { AppTile } from "@/components/icons/homeio-icon";
import { cn } from "@/lib/utils";
import { useAppGridController } from "@/modules/apps/components/app-grid-controller";
import { itemView } from "@/modules/shell/components/launcher";

/**
 * "Apps on the desktop" (boards CDeskApps_*): installed apps as icons from the
 * top-left corner, 8 columns beside the widgets, 11 without them.
 */
export function DesktopApps({ beside }: { beside: boolean }) {
  const { apps, openDashboardForApp } = useAppGridController({});
  if (apps.length === 0) return null;

  return (
    <nav
      aria-label="Apps on the desktop"
      className={cn(
        // ponytail: scrolls past what fits above the taskbar; pages or an "All apps" tile if that gets crowded.
        "absolute top-8 left-8 z-10 grid max-h-[calc(100%-84px-64px)] grid-cols-[repeat(auto-fill,minmax(124px,1fr))] gap-y-3.5 overflow-y-auto",
        // 124px cells: 992px = 8 columns before the widgets (shown from 1100px), 1364px = 11.
        beside ? "w-[calc(100vw-64px)] min-[1100px]:w-[992px]" : "w-[min(1364px,calc(100vw-64px))]",
      )}
    >
      {apps.map((app) => {
        const Fallback = app.icon;
        return (
          <button
            key={app.id}
            type="button"
            aria-label={`Open ${app.name}`}
            onClick={() => void openDashboardForApp(app)}
            className="group flex min-w-0 flex-col items-center gap-2 rounded-[20px] py-2"
          >
            <span className="relative">
              <AppTile
                src={app.logoUrl}
                size={68}
                lift
                className="shadow-[0_4px_14px_rgba(40,24,8,0.14)]"
                fallback={<Fallback className="size-9 text-fg-2" />}
              />
              {itemView(app).attention ? (
                <span aria-hidden className="absolute -right-[3px] -bottom-[3px] size-3.5 rounded-full border-[2.5px] border-white bg-warn" />
              ) : null}
            </span>
            <span className="max-w-full truncate rounded-[10px] bg-glass-strong px-[9px] py-0.5 text-[13px] font-bold text-fg backdrop-blur-md">
              {app.name}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
