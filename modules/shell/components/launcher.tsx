"use client";

import { AppTile, HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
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
  Square,
  TerminalSquare,
  Trash2,
  X,
} from "@/components/icons/platform-icons";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { StatusDot } from "@/components/ui/status-chip";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import type { RecentCommandAction } from "@/lib/desktop/recent-actions";
import { cn } from "@/lib/utils";
import { useDesktopPreferences } from "@/hooks/useDesktopPreferences";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/shared/query-keys";
import { runBackupNowRequest } from "@/modules/settings/hooks/backend/api";
import {
  type AppGridMenuAction,
  useAppGridController,
} from "@/modules/apps/components/app-grid-controller";
import { resolveAppActionTarget, type AppActionTarget, type AppItem } from "@/modules/apps/components/app-grid-presenters";
import type { AppWindowTab } from "@/modules/apps/components/app-window/app-window-model";
import { ContainerCustomizeDialog } from "@/modules/apps/components/container-customize-dialog";
import { UninstallAppDialog } from "@/modules/apps/components/uninstall-app-dialog";
import { appStatusView } from "@/modules/apps/lib/app-status";
import { useStoreCatalog } from "@/modules/apps/hooks/useStoreCatalog";
import { useContainerAction } from "@/modules/apps/hooks/useUnmanagedContainers";
import { formatFileSize, normalizePathForDisplay } from "@/modules/files/components/file-manager-presenters";
import { useSearchFiles } from "@/modules/files/hooks/useFiles";
import { DESKTOP_WINDOWS, type DesktopWindowId } from "@/modules/shell/app-catalog";
import { Command } from "cmdk";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

// The app launcher from the canvas ("App launcher" and "Launcher search").
// Opened by the Super key or the taskbar's grid button. Empty, it shows the
// Homeio tools and your apps; typing turns it into one search over apps,
// actions, settings and the App Store.

type SettingsSection = { id: string; label: string };

type LauncherProps = {
  /** "closed" while the closing animation plays. */
  state: "open" | "closed";
  settingsSections: readonly SettingsSection[];
  recentActions: readonly RecentCommandAction[];
  onClose: () => void;
  onOpenWindow: (id: DesktopWindowId) => void;
  onOpenSettingsSection: (id: string) => void;
  onOpenAppStoreSearch: (input: { search: string; appId?: string }) => void;
  onSelectRecentAction: (action: RecentCommandAction) => void;
  onOpenTerminal: (target: AppActionTarget) => void;
  /** Opens the app window on one of its tabs. */
  onOpenApp: (target: AppActionTarget, tab: AppWindowTab) => void;
  /** Opens Files at a folder. */
  onOpenFilesAt: (path: string[]) => void;
};

type Filter = "all" | "running" | "updates" | "attention";

const STATE_COLOURS = {
  ok: "text-fg-2",
  neutral: "text-fg-3",
  info: "text-accent-ink",
  warn: "text-warn-ink",
  danger: "text-danger-ink",
} as const;

export function itemView(app: AppItem) {
  const view = appStatusView({
    status: app.status === "updating" || app.status === "unmanaged" ? "unknown" : app.status,
    condition: app.condition ?? null,
    // The operation it is in names it: "Removing…", "Installing…", "Restarting…".
    activeOperation: app.busyAction ? { action: app.busyAction, status: "running" } : null,
  });
  if (app.status === "updating" && !app.busyAction) return { ...view, tone: "info" as const, label: "Updating…" };
  return view;
}

function matches(text: string, query: string) {
  return text.toLowerCase().includes(query.toLowerCase());
}

/** The menu's own actions on top of the app grid's: tabs of the app window, and the rename dialog. */
type LauncherAppAction = AppGridMenuAction | "network" | "customize" | "pin" | "backup";

export function Launcher({
  state,
  settingsSections,
  recentActions,
  onClose,
  onOpenWindow,
  onOpenSettingsSection,
  onOpenAppStoreSearch,
  onSelectRecentAction,
  onOpenTerminal,
  onOpenApp,
  onOpenFilesAt,
}: LauncherProps) {
  const [query, setQuery] = useState("");
  // The highlighted result, so Tab can jump to the best match's actions.
  const [highlighted, setHighlighted] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  // A container Homeio did not deploy, whose name, icon and link are being changed.
  const [customizing, setCustomizing] = useState<AppItem | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const containerAction = useContainerAction();
  const controller = useAppGridController({
    onOpenTerminal: (target) => {
      onClose();
      onOpenTerminal(target);
    },
  });

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const views = useMemo(
    () => controller.apps.map((app) => ({ app, view: itemView(app) })),
    [controller.apps],
  );

  const counts = {
    all: views.length,
    running: views.filter((entry) => entry.view.running).length,
    updates: views.filter((entry) => entry.app.updateAvailable).length,
    attention: views.filter((entry) => entry.view.attention).length,
  };

  const filtered = views.filter(({ app, view }) => {
    if (filter === "running") return view.running;
    if (filter === "updates") return app.updateAvailable;
    if (filter === "attention") return view.attention;
    return true;
  });

  const tools = DESKTOP_WINDOWS.filter((spec) => spec.inLauncher);
  const {
    preferences: { pinnedApps },
    togglePinnedApp,
  } = useDesktopPreferences();
  const queryClient = useQueryClient();
  const trimmed = query.trim();

  function runAppAction(app: AppItem, action: LauncherAppAction) {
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
    // Settings, network and logs are tabs of the app window now.
    const tab: AppWindowTab | null =
      action === "settings" ? "settings" : action === "network" ? "network" : action === "logs" ? "logs" : null;
    if (tab) {
      onClose();
      onOpenApp(resolveAppActionTarget(app), tab);
      return;
    }
    if (app.status === "unmanaged" && app.containerName && (action === "start" || action === "stop" || action === "restart")) {
      containerAction.mutate(
        { containerName: app.containerName, action },
        { onError: (error) => toast.error(`${app.name}: ${error.message}`) },
      );
      return;
    }
    void controller.handleMenuAction(action as AppGridMenuAction, app);
  }

  return (
    <div
      className="fixed inset-0 z-[300] font-sans text-fg"
      onKeyDown={(event) => {
        // A dialog opened from here is portalled out; its Escape is its own.
        if (!event.currentTarget.contains(event.target as Node)) return;
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
        const best = trimmed ? views.find(({ app }) => matches(app.name, trimmed)) : undefined;
        if (event.key === "Tab" && best) {
          event.preventDefault();
          setHighlighted(`action:restart:${best.app.id}`);
        }
      }}
    >
      <div
        aria-hidden
        className="homeio-anim-overlay absolute inset-0 bg-scrim backdrop-blur-[40px] backdrop-saturate-[1.6]"
        data-state={state}
        onClick={onClose}
      />

      <Command
        label="App launcher"
        shouldFilter={false}
        loop
        value={highlighted}
        onValueChange={setHighlighted}
        data-state={state}
        className="homeio-anim-dialog pointer-events-none absolute inset-x-0 top-11 bottom-[96px] mx-auto flex w-[min(1040px,calc(100vw-32px))] flex-col items-center gap-[22px]"
      >
        <label className="pointer-events-auto flex h-[54px] w-[min(600px,100%)] shrink-0 items-center gap-3 rounded-full bg-glass-strong px-5 text-fg-2 shadow-[var(--shadow-card)]">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
            <circle cx="11" cy="11" r="6" />
            <path d="M20 20l-4.5-4.5" />
          </svg>
          <Command.Input
            ref={inputRef}
            value={query}
            onValueChange={setQuery}
            placeholder="Search apps, settings and actions"
            aria-label="Search"
            className="min-w-0 flex-1 bg-transparent text-[17px] font-medium text-fg outline-none placeholder:text-fg-3"
          />
          {query ? (
            <span className="shrink-0 text-xs font-bold text-fg-3">Esc to close</span>
          ) : (
            <span
              title="Press the Super key (⊞ or ⌘) anywhere to open this"
              className="flex items-center gap-1.5 rounded-lg bg-surface-2 px-2 py-1 text-xs font-bold text-fg-2"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <rect x="3" y="3" width="8" height="8" rx="1.5" />
                <rect x="13" y="3" width="8" height="8" rx="1.5" />
                <rect x="3" y="13" width="8" height="8" rx="1.5" />
                <rect x="13" y="13" width="8" height="8" rx="1.5" />
              </svg>
              Super
            </span>
          )}
        </label>

        {trimmed ? (
          <SearchResults
            query={trimmed}
            apps={views}
            tools={tools}
            settingsSections={settingsSections}
            recentActions={recentActions}
            onOpenWindow={onOpenWindow}
            onOpenSettingsSection={onOpenSettingsSection}
            onOpenAppStoreSearch={onOpenAppStoreSearch}
            onSelectRecentAction={onSelectRecentAction}
            onOpenApp={(app) => {
              void controller.openDashboardForApp(app);
              onClose();
            }}
            onAppAction={(app, action) => runAppAction(app, action)}
            onOpenFilesAt={(path) => {
              onClose();
              onOpenFilesAt(path);
            }}
          />
        ) : (
          <div className="pointer-events-auto flex min-h-0 w-full flex-1 flex-col items-center gap-[22px] overflow-y-auto pb-4">
            <div role="tablist" aria-label="Filter apps" className="flex flex-wrap justify-center gap-2">
              {(
                [
                  ["all", "All"],
                  ["running", "Running"],
                  ["updates", "Updates"],
                  ["attention", "Needs attention"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={filter === id}
                  onClick={() => setFilter(id)}
                  className={cn(
                    "h-[38px] rounded-full px-[18px] text-sm font-bold shadow-[var(--shadow-hairline)] transition-colors",
                    filter === id ? "bg-fg text-bg" : "bg-surface text-fg hover:bg-surface-2",
                  )}
                >
                  {label}
                  <span className="ml-1.5 font-semibold opacity-70">{counts[id]}</span>
                </button>
              ))}
            </div>

            {filter === "all" ? (
              <section className="flex w-full flex-col gap-2.5">
                <h2 className="ml-3 text-base font-extrabold">Homeio</h2>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-1">
                  {tools.map((spec) => (
                    <button
                      key={spec.id}
                      type="button"
                      onClick={() => onOpenWindow(spec.id)}
                      className="flex flex-col items-center gap-2.5 rounded-[20px] py-3 text-sm font-bold transition-colors hover:bg-hover"
                    >
                      <HomeioIcon name={spec.icon} size={68} lift />
                      {spec.title}
                    </button>
                  ))}
                </div>
              </section>
            ) : null}

            {filter === "all" ? <div className="h-px w-full shrink-0 bg-hairline" /> : null}

            <section className="flex w-full flex-col gap-2.5">
              <div className="ml-3 flex items-baseline gap-2.5">
                <h2 className="text-base font-extrabold">Your apps</h2>
                <span className="text-sm font-semibold text-fg-2">
                  {counts.all} installed{counts.updates > 0 ? ` · ${counts.updates} update${counts.updates === 1 ? "" : "s"}` : ""}
                </span>
              </div>
              {controller.actionError ? (
                <div className="mx-3 flex items-start justify-between gap-2 rounded-2xl bg-danger-soft px-4 py-2.5 text-sm font-semibold text-danger-ink">
                  <span>{controller.actionError}</span>
                  <button type="button" aria-label="Dismiss" onClick={controller.dismissActionError}>
                    <X className="size-4" />
                  </button>
                </div>
              ) : null}
              {controller.isAppsLoading ? (
                <p className="ml-3 text-sm font-semibold text-fg-2">Loading your apps…</p>
              ) : filtered.length === 0 ? (
                <div className="flex flex-col items-center gap-3 py-8 text-center">
                  <span className="text-lg font-extrabold">
                    {counts.all === 0 ? "No apps yet" : "Nothing here"}
                  </span>
                  <span className="max-w-sm text-sm font-medium text-fg-2">
                    {counts.all === 0
                      ? "Jellyfin, Immich, Nextcloud and more are one click away in the App Store."
                      : "No app matches this filter right now."}
                  </span>
                  {counts.all === 0 ? (
                    <button
                      type="button"
                      onClick={() => onOpenWindow("app-store")}
                      className="h-11 rounded-full bg-accent-fill px-5 text-[15px] font-extrabold text-white hover:bg-accent-hover"
                    >
                      Open the App Store
                    </button>
                  ) : null}
                </div>
              ) : (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-x-1 gap-y-1.5">
                  {filtered.map(({ app, view }) => (
                    <AppLauncherTile
                      key={app.id}
                      app={app}
                      label={app.updateAvailable && view.tone === "ok" ? "Update ready" : view.label}
                      labelClass={app.updateAvailable && view.tone === "ok" ? STATE_COLOURS.info : STATE_COLOURS[view.tone]}
                      tone={view.tone}
                      busy={
                        app.status === "updating" ||
                        (containerAction.isPending && containerAction.variables?.containerName === app.containerName)
                      }
                      onOpen={() => {
                        void controller.openDashboardForApp(app);
                        onClose();
                      }}
                      pinned={pinnedApps.includes(app.id)}
                      onAction={(action) => runAppAction(app, action)}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </Command>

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
      <UninstallAppDialog
        open={controller.uninstallDialogOpen}
        appName={controller.uninstallDialogAppName}
        logoUrl={controller.uninstallDialogLogoUrl}
        isSubmitting={controller.uninstallDialogSubmitting}
        error={controller.uninstallDialogError}
        onOpenChange={controller.handleUninstallDialogOpenChange}
        onConfirm={controller.confirmUninstall}
      />
    </div>
  );
}

function AppLauncherTile({
  app,
  label,
  labelClass,
  tone,
  busy,
  pinned,
  onOpen,
  onAction,
}: {
  app: AppItem;
  pinned: boolean;
  label: string;
  labelClass: string;
  tone: "ok" | "neutral" | "info" | "warn" | "danger";
  busy: boolean;
  onOpen: () => void;
  onAction: (action: LauncherAppAction) => void;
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
  const address = app.webUiUrl
    ? app.webUiUrl.replace(/^https?:\/\//, "").replace(/\/$/, "")
    : app.webUiPort && typeof window !== "undefined"
      ? `${window.location.hostname}:${app.webUiPort}`
      : null;
  const Fallback = app.icon;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          onClick={onOpen}
          className="flex flex-col items-center gap-2 rounded-[20px] py-3 transition-colors hover:bg-hover data-[state=open]:bg-hover"
        >
          <AppTile
            src={app.logoUrl}
            size={68}
            lift
            className="shadow-[0_4px_14px_rgba(40,24,8,0.14)]"
            fallback={<Fallback className="size-9 text-fg-2" />}
          />
          <span className="max-w-[104px] truncate text-sm font-bold">{app.name}</span>
          <span className={cn("-mt-1 text-xs font-bold", labelClass)}>{label}</span>
        </button>
      </ContextMenuTrigger>
      {/* "Right-click an app" on the canvas: who it is and how it is, then what to do. */}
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
            {app.isHomeio ? null : lifecycle}
            <ContextMenuSeparator />
            <p className="px-2.5 pt-1 pb-2 text-[12.5px] leading-snug font-semibold text-fg-2">
              Started outside Homeio, so its settings, updates and uninstall stay with whoever runs it.
            </p>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

const ROW =
  "flex h-[60px] cursor-pointer items-center gap-3 rounded-[18px] px-3 text-left outline-none data-[selected=true]:bg-accent-soft";
const GROUP_HEADING =
  "[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:pb-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-extrabold [&_[cmdk-group-heading]]:text-fg-3";

function ResultRow({
  value,
  icon,
  title,
  subtitle,
  kind,
  onSelect,
}: {
  value: string;
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
  kind: React.ReactNode;
  onSelect: () => void;
}) {
  return (
    <Command.Item value={value} onSelect={onSelect} className={ROW}>
      {icon}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[15px] font-extrabold">{title}</span>
        {subtitle ? <span className="truncate text-[13px] font-semibold text-fg-2">{subtitle}</span> : null}
      </span>
      <span className="shrink-0 text-xs font-bold text-fg-3">{kind}</span>
    </Command.Item>
  );
}

function SearchResults({
  query,
  apps,
  tools,
  settingsSections,
  recentActions,
  onOpenWindow,
  onOpenSettingsSection,
  onOpenAppStoreSearch,
  onSelectRecentAction,
  onOpenApp,
  onAppAction,
  onOpenFilesAt,
}: {
  query: string;
  apps: { app: AppItem; view: ReturnType<typeof itemView> }[];
  tools: typeof DESKTOP_WINDOWS;
  settingsSections: readonly SettingsSection[];
  recentActions: readonly RecentCommandAction[];
  onOpenWindow: (id: DesktopWindowId) => void;
  onOpenSettingsSection: (id: string) => void;
  onOpenAppStoreSearch: (input: { search: string; appId?: string }) => void;
  onSelectRecentAction: (action: RecentCommandAction) => void;
  onOpenApp: (app: AppItem) => void;
  onAppAction: (app: AppItem, action: LauncherAppAction) => void;
  onOpenFilesAt: (path: string[]) => void;
}) {
  const debounced = useDebouncedValue(query, 180);
  const store = useStoreCatalog({ search: debounced || undefined });
  const files = useSearchFiles({ query: debounced, enabled: debounced.length >= 2 });

  const appMatches = apps.filter(({ app }) => matches(app.name, query));
  const toolMatches = tools.filter((spec) => matches(`${spec.title} ${spec.commandSubtitle}`, query));
  const best = appMatches[0];
  const otherMatches = appMatches.slice(1, 4);
  const settingMatches = settingsSections.filter((section) => matches(section.label, query));
  const recentMatches = recentActions
    .filter((action) => matches(`${action.title} ${action.subtitle}`, query))
    .slice(0, 3);
  // Apps/ and AppData/ hold the apps' own files (compose stacks, databases), not the user's.
  const fileMatches = (files.data?.entries ?? [])
    .filter((entry) => !/^\/?(Apps|AppData)(\/|$)/.test(entry.path))
    .slice(0, 3);
  const installedIds = new Set(apps.map(({ app }) => app.id));
  // The Store also matches descriptions; apps named like the query come first.
  const storeMatches = (store.data?.apps ?? [])
    .filter((app) => !installedIds.has(app.id))
    .sort((a, b) => Number(matches(b.name, query)) - Number(matches(a.name, query)))
    .slice(0, 5);

  const actionIcon = (name: HomeioIconName) => <HomeioIcon name={name} size={40} />;
  const address = (app: AppItem) =>
    app.webUiUrl
      ? app.webUiUrl.replace(/^https?:\/\//, "").replace(/\/$/, "")
      : app.webUiPort && typeof window !== "undefined"
        ? `${window.location.hostname}:${app.webUiPort}`
        : null;

  return (
    <Command.List className="pointer-events-auto w-[min(720px,100%)] min-h-0 overflow-y-auto rounded-[28px] bg-glass-strong p-2 shadow-[var(--shadow-panel)] backdrop-blur-[30px]">
      <Command.Empty className="flex flex-col items-center gap-1 py-10 text-center">
        <span className="text-[15px] font-extrabold">
          {store.isFetching || files.isFetching ? "Searching…" : `Nothing found for “${query}”`}
        </span>
        <span className="text-sm font-medium text-fg-2">Try an app name, a setting, a tool or a file.</span>
      </Command.Empty>

      {best ? (
        <Command.Group heading="Best match" className={GROUP_HEADING}>
          <ResultRow
            value={`app:${best.app.id}`}
            icon={<AppTile src={best.app.logoUrl} size={40} fallback={<best.app.icon className="size-6 text-fg-2" />} />}
            title={best.app.name}
            subtitle={[best.view.label, address(best.app)].filter(Boolean).join(" · ")}
            kind={
              <span className="flex items-center gap-1.5">
                <kbd className="rounded-md bg-surface-2 px-1.5 py-0.5 font-sans text-[11px] font-extrabold text-fg-2">Enter</kbd>
                Open
              </span>
            }
            onSelect={() => onOpenApp(best.app)}
          />
        </Command.Group>
      ) : null}

      {best ? (
        <Command.Group heading="Actions" className={GROUP_HEADING}>
          <ResultRow
            value={`action:restart:${best.app.id}`}
            icon={actionIcon("auto-heal")}
            title={`Restart ${best.app.name}`}
            subtitle="Stops and starts it again"
            kind="Action"
            onSelect={() => onAppAction(best.app, "restart")}
          />
          <ResultRow
            value={`action:logs:${best.app.id}`}
            icon={actionIcon("logs")}
            title={`Show ${best.app.name} logs`}
            subtitle="Live, with errors highlighted"
            kind="Action"
            onSelect={() => onAppAction(best.app, "logs")}
          />
          <ResultRow
            value={`action:update:${best.app.id}`}
            icon={actionIcon("update")}
            title={best.app.updateAvailable ? `Update ${best.app.name}` : `Check ${best.app.name} for updates`}
            subtitle={best.app.updateAvailable ? "A new version is available" : "Asks the store for a newer version"}
            kind="Action"
            onSelect={() => onAppAction(best.app, best.app.updateAvailable ? "update-now" : "update")}
          />
        </Command.Group>
      ) : null}

      {otherMatches.length > 0 || toolMatches.length > 0 ? (
        <Command.Group heading={best ? "Also matching" : "Best match"} className={GROUP_HEADING}>
          {otherMatches.map(({ app, view }) => (
            <ResultRow
              key={app.id}
              value={`app:${app.id}`}
              icon={<AppTile src={app.logoUrl} size={40} fallback={<app.icon className="size-6 text-fg-2" />} />}
              title={app.name}
              subtitle={view.label}
              kind="App"
              onSelect={() => onOpenApp(app)}
            />
          ))}
          {toolMatches.map((spec) => (
            <ResultRow
              key={spec.id}
              value={`tool:${spec.id}`}
              icon={actionIcon(spec.icon)}
              title={spec.title}
              subtitle={spec.commandSubtitle}
              kind="Homeio"
              onSelect={() => onOpenWindow(spec.id)}
            />
          ))}
        </Command.Group>
      ) : null}

      {best || settingMatches.length > 0 || recentMatches.length > 0 || fileMatches.length > 0 ? (
        <Command.Group heading="Settings and files" className={GROUP_HEADING}>
          {best && best.app.status !== "unmanaged" ? (
            <ResultRow
              value={`setting:network:${best.app.id}`}
              icon={actionIcon("network")}
              title={`${best.app.name} network and access`}
              subtitle="Ports, Tailscale and public link"
              kind="Setting"
              onSelect={() => onAppAction(best.app, "network")}
            />
          ) : null}
          {settingMatches.map((section) => (
            <ResultRow
              key={section.id}
              value={`setting:${section.id}`}
              icon={actionIcon("settings")}
              title={section.label}
              subtitle="In Settings"
              kind="Setting"
              onSelect={() => onOpenSettingsSection(section.id)}
            />
          ))}
          {recentMatches.map((action) => (
            <ResultRow
              key={action.key}
              value={`recent:${action.key}`}
              icon={actionIcon("system")}
              title={action.title}
              subtitle={action.subtitle}
              kind="Recent"
              onSelect={() => onSelectRecentAction(action)}
            />
          ))}
          {fileMatches.map((entry) => {
            const segments = entry.path.split("/").filter(Boolean);
            const folder = segments.slice(0, -1);
            return (
              <ResultRow
                key={entry.path}
                value={`file:${entry.path}`}
                icon={actionIcon(entry.type === "folder" ? "folder-data" : "files")}
                title={entry.name}
                subtitle={[["Data", ...normalizePathForDisplay(folder)].join(" › "), entry.sizeBytes ? formatFileSize(entry.sizeBytes) : null]
                  .filter(Boolean)
                  .join(" · ")}
                kind={entry.type === "folder" ? "Folder" : "File"}
                onSelect={() => onOpenFilesAt(entry.type === "folder" ? segments : folder)}
              />
            );
          })}
        </Command.Group>
      ) : null}

      {storeMatches.length > 0 ? (
        <Command.Group heading="In the App Store" className={GROUP_HEADING}>
          {storeMatches.map((app) => (
            <ResultRow
              key={app.id}
              value={`store:${app.id}`}
              icon={<AppTile src={app.logoUrl} size={40} />}
              title={app.name}
              subtitle={app.description}
              kind="Install"
              onSelect={() => onOpenAppStoreSearch({ search: app.name, appId: app.id })}
            />
          ))}
        </Command.Group>
      ) : null}

      <div className="mt-1 flex flex-wrap items-center gap-4 border-t border-hairline px-3 pt-2.5 pb-1 text-xs font-bold text-fg-3">
        <span>↑↓ move</span>
        <span>Enter open</span>
        {best ? <span>Tab actions for {best.app.name}</span> : null}
        <span className="ml-auto">The Super key opens this anywhere</span>
      </div>
    </Command.List>
  );
}
