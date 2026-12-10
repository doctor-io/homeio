"use client";

import { AppTile } from "@/components/icons/homeio-icon";
import { orderBy } from "@/lib/desktop/appearance";
import { cn } from "@/lib/utils";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import type { AppActionTarget } from "@/modules/apps/components/app-grid-presenters";
import type { AppWindowTab } from "@/modules/apps/components/app-window/app-window-model";
import {
  AppMenuContent,
  useAppMenu,
} from "@/modules/shell/components/app-menu";
import { itemView } from "@/modules/shell/components/launcher";
import { useReorder } from "@/hooks/useReorder";
import { useDesktopLinks } from "@/hooks/useDesktopLinks";
import { desktopLinkOrderId, type DesktopLink } from "@/lib/shared/contracts/desktop-links";
import { DesktopLinkDialog, DesktopLinkMenuContent, LinkTile, openLink } from "@/modules/shell/components/desktop-link";
import { useState } from "react";
import { toast } from "sonner";

const CELL = 128;

/**
 * "Apps on the desktop" (boards CDeskApps_*): installed apps as a block centred in
 * the free space, like a tablet in landscape. Beside the widgets (shown from
 * 1100px) the tiles share their top line; alone, the block sits in the upper
 * third. It is as wide as its first row, up to 8 columns (11 without widgets),
 * and later rows start at its left edge so icons don't shift when one is added.
 * In "Edit home screen" the icons wiggle and drag into a new order; otherwise a
 * right-click opens the same app menu as the launcher. Links (issue #76) sit in
 * the same grid and order, with their own short menu.
 */
export function DesktopApps({
  beside,
  editing,
  order,
  onReorder,
  onOpenApp,
  onOpenTerminal,
}: {
  beside: boolean;
  editing: boolean;
  order: string[];
  onReorder: (order: string[]) => void;
  onOpenApp: (target: AppActionTarget, tab: AppWindowTab) => void;
  onOpenTerminal: (target: AppActionTarget) => void;
}) {
  const menu = useAppMenu({ onOpenApp, onOpenTerminal });
  const { apps, openDashboardForApp } = menu.controller;
  const { links, remove } = useDesktopLinks();
  const [editingLink, setEditingLink] = useState<DesktopLink | null>(null);
  const tiles = [
    ...apps.map((app) => ({ id: app.id, app })),
    ...links.map((link) => ({ id: desktopLinkOrderId(link.id), link })),
  ];
  const sorted = orderBy(tiles, order, (tile) => tile.id);
  const reorder = useReorder(
    sorted.map((tile) => tile.id),
    onReorder,
    editing,
  );
  const linkDialog = editingLink ? (
    <DesktopLinkDialog key={editingLink.id} link={editingLink} open onOpenChange={(open) => !open && setEditingLink(null)} />
  ) : null;
  if (tiles.length === 0) return menu.dialogs;
  const byId = new Map(sorted.map((tile) => [tile.id, tile]));
  const cols = Math.min(tiles.length, beside ? 8 : 11);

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
        {reorder.order.map((id, index) => {
          const tile = byId.get(id);
          if (!tile) return null;
          const lifted = reorder.dragging === id;
          const jiggle =
            editing && !lifted && (index % 2 ? "animate-homeio-jiggle-alt" : "animate-homeio-jiggle");
          if ("link" in tile && tile.link) {
            const link = tile.link;
            return (
              <ContextMenu key={id}>
                <ContextMenuTrigger asChild disabled={editing}>
                  <button
                    type="button"
                    aria-label={editing ? `Move ${link.name}` : `Open ${link.name}`}
                    onClick={editing ? undefined : () => openLink(link.url)}
                    {...reorder.itemProps(id)}
                    className={cn("flex min-w-0 flex-col items-center gap-2 rounded-[20px] py-2", editing && "cursor-grab", jiggle)}
                  >
                    {lifted ? (
                      <span className="block size-[76px] rounded-[23px] border-2 border-dashed border-white/80 bg-white/15" />
                    ) : (
                      <LinkTile link={link} size={76} lift={!editing} className="shadow-[0_4px_14px_rgba(40,24,8,0.14)]" />
                    )}
                    <span
                      className={cn(
                        "max-w-full truncate rounded-[10px] px-[9px] py-0.5 text-[13px] font-bold text-fg",
                        lifted ? "invisible" : "bg-glass-strong backdrop-blur-md",
                      )}
                    >
                      {link.name}
                    </span>
                  </button>
                </ContextMenuTrigger>
                <DesktopLinkMenuContent
                  link={link}
                  onEdit={() => setEditingLink(link)}
                  onRemove={() =>
                    remove.mutate(link.id, {
                      onSuccess: () => toast.success(`${link.name} removed`),
                      onError: (error) => toast.error(error.message),
                    })
                  }
                />
              </ContextMenu>
            );
          }
          const app = "app" in tile ? tile.app : null;
          if (!app) return null;
          const Fallback = app.icon;
          const view = itemView(app);
          return (
            <ContextMenu key={id}>
              <ContextMenuTrigger asChild disabled={editing}>
                <button
                  type="button"
                  aria-label={editing ? `Move ${app.name}` : `Open ${app.name}`}
                  onClick={
                    editing ? undefined : () => void openDashboardForApp(app)
                  }
                  {...reorder.itemProps(id)}
                  className={cn(
                    "flex min-w-0 flex-col items-center gap-2 rounded-[20px] py-2",
                    editing && "cursor-grab",
                    jiggle,
                  )}
                >
                  <span className="relative">
                    {lifted ? (
                      // Where it will land: the gap from the "dragging an icon" board.
                      <span className="block size-[76px] rounded-[23px] border-2 border-dashed border-white/80 bg-white/15" />
                    ) : (
                      <AppTile
                        src={app.logoUrl}
                        size={76}
                        lift={!editing}
                        className="shadow-[0_4px_14px_rgba(40,24,8,0.14)]"
                        fallback={<Fallback className="size-10 text-fg-2" />}
                      />
                    )}
                    {!lifted && app.busyAction ? (
                      // Installing, redeploying after Settings, updating…: the icon carries its progress.
                      <span
                        role="progressbar"
                        aria-label={view.label}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={app.busyProgress ?? 0}
                        className="absolute inset-x-[10px] bottom-[9px] h-[5px] overflow-hidden rounded-full bg-black/30"
                      >
                        <span
                          className="block h-full rounded-full bg-white transition-[width] duration-500"
                          style={{ width: `${Math.max(4, Math.min(100, app.busyProgress ?? 0))}%` }}
                        />
                      </span>
                    ) : null}
                    {!lifted && view.attention ? (
                      <span
                        aria-hidden
                        className="absolute -right-[3px] -bottom-[3px] size-3.5 rounded-full border-[2.5px] border-white bg-warn"
                      />
                    ) : null}
                  </span>
                  <span
                    className={cn(
                      "max-w-full truncate rounded-[10px] px-[9px] py-0.5 text-[13px] font-bold text-fg",
                      lifted ? "invisible" : "bg-glass-strong backdrop-blur-md",
                    )}
                  >
                    {app.busyAction ? view.label : app.name}
                  </span>
                </button>
              </ContextMenuTrigger>
              <AppMenuContent
                app={app}
                label={
                  app.updateAvailable && view.tone === "ok"
                    ? "Update ready"
                    : view.label
                }
                tone={view.tone}
                busy={menu.isBusy(app)}
                pinned={menu.pinnedApps.includes(app.id)}
                onAction={(action) => menu.run(app, action)}
              />
            </ContextMenu>
          );
        })}
      </nav>
      {menu.dialogs}
      {linkDialog}
    </div>
  );
}
