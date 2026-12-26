"use client";

import {
  Download,
  ExternalLink,
  Globe,
  HardDriveUpload,
  Pencil,
  Pin,
  PinOff,
  Play,
  RotateCcw,
  ScrollText,
  Settings2,
  ShieldCheck,
  Square,
  TerminalSquare,
  Trash2,
} from "@/components/icons/platform-icons";
import { ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut } from "@/components/ui/context-menu";
import { StatusDot } from "@/components/ui/status-chip";
import { useDesktopPreferences } from "@/hooks/useDesktopPreferences";
import { queryKeys } from "@/lib/shared/query-keys";
import { useQueryClient } from "@tanstack/react-query";
import { runBackupNowRequest } from "@/modules/settings/hooks/backend/api";
import { type AppGridMenuAction, useAppGridController } from "@/modules/apps/components/app-grid-controller";
import { appAddressLabel, resolveAppActionTarget, type AppActionTarget, type AppItem } from "@/modules/apps/components/app-grid-presenters";
import type { AppWindowTab } from "@/modules/apps/components/app-window/app-window-model";
import { AdoptContainerDialog } from "@/modules/apps/components/adopt-container-dialog";
import { ContainerCustomizeDialog } from "@/modules/apps/components/container-customize-dialog";
import { RemoveContainerDialog } from "@/modules/apps/components/remove-container-dialog";
import { UninstallAppDialog } from "@/modules/apps/components/uninstall-app-dialog";
import { useContainerAction } from "@/modules/apps/hooks/useUnmanagedContainers";
import { useState } from "react";
import { toast } from "sonner";

/** The menu's own actions on top of the app grid's: tabs of the app window, and the rename dialog. */
export type AppMenuAction = AppGridMenuAction | "network" | "customize" | "pin" | "backup" | "adopt" | "remove-container";

/**
 * What right-clicking an app does, wherever the app is shown (launcher, desktop).
 * `dialogs` holds the dialogs those actions open (uninstall, rename, take over, remove): render it once.
 */
export function useAppMenu({
  onOpenApp,
  onOpenTerminal,
  beforeOpen,
}: {
  onOpenApp: (target: AppActionTarget, tab: AppWindowTab) => void;
  onOpenTerminal: (target: AppActionTarget) => void;
  /** Runs before a window opens, e.g. to close the launcher. */
  beforeOpen?: () => void;
}) {
  const [customizing, setCustomizing] = useState<AppItem | null>(null);
  const [adopting, setAdopting] = useState<AppItem | null>(null);
  const [removing, setRemoving] = useState<AppItem | null>(null);
  const containerAction = useContainerAction();
  const controller = useAppGridController({
    onOpenTerminal: (target) => {
      beforeOpen?.();
      onOpenTerminal(target);
    },
    onOpenStopped: (app) => {
      if (app.status !== "unmanaged") {
        beforeOpen?.();
        onOpenApp(resolveAppActionTarget(app), "overview");
        return;
      }
      toast(`${app.name} isn’t running`, {
        action: app.containerName ? { label: "Start", onClick: () => runOnContainer(app, "start") } : undefined,
      });
    },
  });
  const {
    preferences: { pinnedApps },
    togglePinnedApp,
  } = useDesktopPreferences();
  const queryClient = useQueryClient();

  function runOnContainer(app: AppItem, action: "start" | "stop" | "restart") {
    if (!app.containerName) return;
    containerAction.mutate(
      { containerName: app.containerName, action },
      { onError: (error) => toast.error(`${app.name}: ${error.message}`) },
    );
  }

  function run(app: AppItem, action: AppMenuAction) {
    if (action === "pin") {
      togglePinnedApp(app.id);
      return;
    }
    if (action === "backup") {
      // Backups are of the whole server (its database and data), which includes this app.
      toast.promise(
        runBackupNowRequest().then(() => queryClient.invalidateQueries({ queryKey: queryKeys.systemBackups })),
        {
          loading: "Backing up the server…",
          success: `Backed up, ${app.name} included`,
          error: (error: unknown) => (error instanceof Error ? error.message : "The backup didn’t finish."),
        },
      );
      return;
    }
    if (action === "customize") {
      setCustomizing(app);
      return;
    }
    if (action === "adopt") {
      setAdopting(app);
      return;
    }
    if (action === "remove-container") {
      setRemoving(app);
      return;
    }
    // Settings, network and logs are tabs of the app window now.
    const tab: AppWindowTab | null =
      action === "settings" ? "settings" : action === "network" ? "network" : action === "logs" ? "logs" : null;
    if (tab) {
      beforeOpen?.();
      onOpenApp(resolveAppActionTarget(app), tab);
      return;
    }
    if (app.status === "unmanaged" && app.containerName && (action === "start" || action === "stop" || action === "restart")) {
      runOnContainer(app, action);
      return;
    }
    void controller.handleMenuAction(action as AppGridMenuAction, app);
  }

  const isBusy = (app: AppItem) =>
    app.status === "updating" || (containerAction.isPending && containerAction.variables?.containerName === app.containerName);

  const dialogs = (
    <>
      {customizing?.containerName ? (
        <ContainerCustomizeDialog
          containerName={customizing.containerName}
          current={{
            displayName: customizing.name !== customizing.containerName ? customizing.name : null,
            iconUrl: customizing.logoUrl,
            dashboardUrl: customizing.webUiUrl,
          }}
          open
          onOpenChange={(open) => !open && setCustomizing(null)}
        />
      ) : null}
      {adopting?.containerName ? (
        <AdoptContainerDialog
          containerName={adopting.containerName}
          displayName={adopting.name}
          iconUrl={adopting.logoUrl}
          open
          onOpenChange={(open) => !open && setAdopting(null)}
        />
      ) : null}
      {removing?.containerName ? (
        <RemoveContainerDialog
          containerName={removing.containerName}
          displayName={removing.name}
          iconUrl={removing.logoUrl}
          open
          onOpenChange={(open) => !open && setRemoving(null)}
        />
      ) : null}
      <UninstallAppDialog
        open={controller.uninstallDialogOpen}
        appName={controller.uninstallDialogAppName}
        logoUrl={controller.uninstallDialogLogoUrl}
        isSubmitting={controller.uninstallDialogSubmitting}
        error={controller.uninstallDialogError}
        onOpenChange={controller.handleUninstallDialogOpenChange}
        onConfirm={controller.confirmUninstall}
      />
    </>
  );

  return { controller, run, isBusy, pinnedApps, dialogs };
}

/** The end of a container's menu: hand it to Homeio, or delete it. */
function TakeOverItems({ disabled, busy, onAction }: { disabled: boolean; busy: boolean; onAction: (action: AppMenuAction) => void }) {
  return (
    <>
      <ContextMenuSeparator />
      <ContextMenuItem className="text-link" disabled={disabled} onSelect={() => onAction("adopt")}>
        <ShieldCheck /> Manage with Homeio…
      </ContextMenuItem>
      <ContextMenuItem variant="destructive" disabled={disabled || busy} onSelect={() => onAction("remove-container")}>
        <Trash2 /> Remove…
      </ContextMenuItem>
      <ContextMenuSeparator />
      <p className="px-2.5 pt-1 pb-2 text-[12.5px] leading-snug font-semibold text-fg-2">
        Started outside Homeio. Let Homeio manage it to change its settings and uninstall it here.
      </p>
    </>
  );
}

/** The menu for one app (board "Right-click an app"); goes inside a <ContextMenu> after its trigger. */
export function AppMenuContent({
  app,
  label,
  tone,
  busy,
  pinned,
  onAction,
}: {
  app: AppItem;
  label: string;
  tone: "ok" | "neutral" | "info" | "warn" | "danger";
  busy: boolean;
  pinned: boolean;
  onAction: (action: AppMenuAction) => void;
}) {
  const managed = app.status !== "unmanaged";
  const running = managed
    ? app.status === "running" || app.status === "partial"
    : !["stopped", "crashed", "created", "unknown"].includes(app.condition?.condition ?? "unknown");
  const hasUrl = Boolean(app.webUiUrl || app.webUiPort);
  const lifecycle = (
    <>
      <ContextMenuItem disabled={busy} onSelect={() => onAction("restart")}>
        <RotateCcw /> Restart
      </ContextMenuItem>
      {running ? (
        <ContextMenuItem disabled={busy} onSelect={() => onAction("stop")}>
          <Square /> Stop
        </ContextMenuItem>
      ) : (
        <ContextMenuItem disabled={busy} onSelect={() => onAction("start")}>
          <Play /> Start
        </ContextMenuItem>
      )}
    </>
  );
  const address = appAddressLabel(app);
  // "Right-click an app" on the canvas: who it is and how it is, then what to do.
  return (
    <ContextMenuContent aria-label={app.name} className="w-[300px]">
      <div className="flex items-center gap-2.5 px-2.5 pt-2 pb-2.5">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[15px] font-extrabold">{app.name}</span>
          <span className="truncate text-[12.5px] font-semibold text-fg-2">
            {managed ? (address ? `${label} · ${address}` : label) : `${label} · not deployed by Homeio`}
          </span>
        </span>
        <StatusDot tone={tone} pulse={tone === "ok"} />
      </div>
      <ContextMenuItem disabled={!hasUrl} onSelect={() => onAction("open")}>
        <ExternalLink /> Open
        <ContextMenuShortcut>Enter</ContextMenuShortcut>
      </ContextMenuItem>
      {managed ? (
        <>
          <ContextMenuSeparator />
          {lifecycle}
          {app.updateAvailable ? (
            <ContextMenuItem disabled={busy} onSelect={() => onAction("update-now")}>
              <Download /> Update
              <span className="ml-auto flex h-[22px] items-center rounded-full bg-accent-soft px-2 text-[11.5px] font-extrabold text-accent-ink">
                New
              </span>
            </ContextMenuItem>
          ) : null}
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => onAction("settings")}>
            <Settings2 /> Settings…
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => onAction("network")}>
            <Globe /> Network and access…
          </ContextMenuItem>
          <ContextMenuItem disabled={!app.containerName} onSelect={() => onAction("logs")}>
            <ScrollText /> Logs
          </ContextMenuItem>
          <ContextMenuItem disabled={!app.containerName} onSelect={() => onAction("terminal")}>
            <TerminalSquare /> Terminal
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => onAction("backup")}>
            <HardDriveUpload /> Back up now
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => onAction("pin")}>
            {pinned ? <PinOff /> : <Pin />} {pinned ? "Unpin from taskbar" : "Pin to taskbar"}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem variant="destructive" disabled={busy} onSelect={() => onAction("remove")}>
            <Trash2 /> Uninstall…
          </ContextMenuItem>
        </>
      ) : (
        // "Right-click a container Homeio did not deploy" on the canvas.
        <>
          <ContextMenuItem onSelect={() => onAction("customize")}>
            <Pencil /> Name, icon and link…
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem disabled={!app.containerName} onSelect={() => onAction("logs")}>
            <ScrollText /> Live logs
          </ContextMenuItem>
          <ContextMenuItem disabled={!app.containerName} onSelect={() => onAction("terminal")}>
            <TerminalSquare /> Open a terminal inside
          </ContextMenuItem>
          {/* Homeio's own container and database stay up: stopping them would stop this page. */}
          {app.isHomeio ? null : (
            <>
              {lifecycle}
              <TakeOverItems disabled={!app.containerName} busy={busy} onAction={onAction} />
            </>
          )}
        </>
      )}
    </ContextMenuContent>
  );
}
