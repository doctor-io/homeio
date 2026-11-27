"use client";

import { AppTile } from "@/components/icons/homeio-icon";
import { cn } from "@/lib/utils";
import { useAppGridController } from "@/modules/apps/components/app-grid-controller";
import { itemView } from "@/modules/shell/components/launcher";

const CELL = 128;

/**
 * "Apps on the desktop" (boards CDeskApps_*): installed apps as a block centred in
 * the free space, like a tablet in landscape. Beside the widgets (shown from
 * 1100px) the tiles share their top line; alone, the block sits in the upper
 * third. It is as wide as its first row, up to 8 columns (11 without widgets),
 * and later rows start at its left edge so icons don't shift when one is added.
 */
export function DesktopApps({ beside }: { beside: boolean }) {
  const { apps, openDashboardForApp } = useAppGridController({});
  if (apps.length === 0) return null;
  const cols = Math.min(apps.length, beside ? 8 : 11);

  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-0 top-[15vh] z-10 flex justify-center px-8",
        // Free space ends 24px before the 344px widget column (right-6).
        beside && "min-[1100px]:top-4 min-[1100px]:right-[392px]",
      )}
    >
      <nav
        aria-label="Apps on the desktop"
        style={{ width: cols * CELL }}
        // ponytail: scrolls past what fits above the taskbar; pages or an "All apps" tile if that gets crowded.
        className="pointer-events-auto grid max-h-[calc(100vh-15vh-116px)] max-w-full grid-cols-[repeat(auto-fill,minmax(128px,1fr))] gap-y-[18px] overflow-y-auto"
      >
        {apps.map((app) => {
          const Fallback = app.icon;
          return (
            <button
              key={app.id}
              type="button"
              aria-label={`Open ${app.name}`}
              onClick={() => void openDashboardForApp(app)}
              className="flex min-w-0 flex-col items-center gap-2 rounded-[20px] py-2"
            >
              <span className="relative">
                <AppTile
                  src={app.logoUrl}
                  size={76}
                  lift
                  className="shadow-[0_4px_14px_rgba(40,24,8,0.14)]"
                  fallback={<Fallback className="size-10 text-fg-2" />}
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
    </div>
  );
}
