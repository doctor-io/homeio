"use client";

import { AppTile, HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { Bell, Lock, LogOut, Music, Pause, Play, Power, SkipBack, SkipForward, X } from "@/components/icons/platform-icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { current, nowPlaying, useNowPlaying } from "@/lib/client/now-playing";
import { cn } from "@/lib/utils";
import { useInstalledApps } from "@/modules/apps/hooks/useInstalledApps";
import type { useStatusBarData } from "@/modules/system/components/status-bar/use-status-bar-data";
import {
  nextBackupAt,
  useBackupsState,
  useSecurityState,
  useTailscaleStatus,
} from "@/modules/system/hooks/useQuickStatus";
import { useDoNotDisturb } from "@/modules/system/hooks/useNotifications";
import { ACCOUNT_PAGE, REMOTE_ACCESS_NOTICES, isRemoteAccessPaused } from "@/lib/shared/contracts/remote-access";
import { useRemoteAccess } from "@/modules/settings/hooks/useRemoteAccess";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useSystemUpdateStatus } from "@/modules/system/hooks/useSystemUpdateStatus";
import { useEffect, useState } from "react";

// "Notifications and quick settings" from the canvas: the clock, a grid of
// status tiles, then the notification list. A tile shows a state and opens the
// settings section that changes it.

type NotificationCenterProps = {
  className?: string;
  /** Owned by the shell, so the taskbar badge and this list share one state. */
  feed: Pick<
    ReturnType<typeof useStatusBarData>,
    "notifications" | "unreadCount" | "markAllRead" | "clearNotifications"
  >;
  onOpenSettings: (sectionId?: string) => void;
  onLock: () => void;
  onSignOut: () => void;
  /** Open/close animation; see CalendarWeatherPanel for why it lives here. */
  state?: "open" | "closed";
};

type Tile = {
  label: string;
  detail: string;
  icon: HomeioIconName;
  on: boolean;
  section?: string;
  /** Switches in place instead of opening a settings section. */
  onToggle?: () => void;
};

/** Ctrl/⌘ L locks (useDesktopShortcuts); show the one this keyboard has. */
const shortcutModifier = () => (typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘" : "Ctrl");

// Notifications carry no icon: the title says what they are about.
const TITLE_ICONS: [RegExp, HomeioIconName][] = [
  [/temperature/i, "metric-temperature"],
  [/memory/i, "metric-memory"],
  [/cpu/i, "metric-cpu"],
  [/disk|storage/i, "storage"],
  [/backup|not copied/i, "backup"],
  [/sign-in|security|firewall/i, "firewall"],
  [/update/i, "update"],
  [/^app/i, "apps"],
  [/^(your trial|your address|remote access)/i, "language"],
];
const iconFor = (title: string) => TITLE_ICONS.find(([pattern]) => pattern.test(title))?.[1] ?? "system";

/** Plan notices open the account page. Board CTrialEndX 1-4. */
function planAction(title: string) {
  if (title.startsWith(REMOTE_ACCESS_NOTICES.release)) return "Keep my address";
  return title.startsWith(REMOTE_ACCESS_NOTICES.trialEnds) || title === REMOTE_ACCESS_NOTICES.paused ? "Choose a plan" : null;
}

function useTiles(): Tile[] {
  const { data: remote } = useRemoteAccess();
  const { data: tailscale } = useTailscaleStatus();
  const { data: security } = useSecurityState();
  const { data: backups } = useBackupsState();
  const { data: updates } = useSystemUpdateStatus();
  const next = nextBackupAt(backups?.settings);
  const doNotDisturb = useDoNotDisturb();
  const isDemoMode = useCurrentUser().data?.isDemoMode;

  const tiles: Tile[] = [
    {
      label: "Remote access",
      detail: !remote?.enabled ? "Off" : isRemoteAccessPaused(remote) ? "Paused" : remote.connected ? (remote.domain ?? "Connected") : "Not connected",
      icon: "language",
      on: Boolean(remote?.enabled && remote.connected && !isRemoteAccessPaused(remote)),
      section: "network",
    },
    {
      label: "Tailscale",
      detail: tailscale?.connected ? "Connected" : tailscale?.installed ? "Not connected" : "Off",
      icon: "tailscale",
      on: Boolean(tailscale?.connected),
      section: "integrations",
    },
    {
      label: "Firewall",
      detail: security?.firewallEnabled ? "Active" : "Off",
      icon: "firewall",
      on: Boolean(security?.firewallEnabled),
      section: "security",
    },
    {
      label: "Backups",
      detail: next
        ? `${next.toDateString() === new Date().toDateString() ? "Tonight" : next.toLocaleDateString(undefined, { weekday: "short" })} ${next.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`
        : "Off",
      icon: "backup",
      on: Boolean(next),
      section: "backup",
    },
    {
      label: "Updates",
      detail: updates?.updateAvailable
        ? `${updates.latestVersion ?? "New version"} ready`
        : "Up to date",
      icon: "update",
      on: Boolean(updates?.updateAvailable),
      section: "updates",
    },
    {
      label: "Do not disturb",
      detail: doNotDisturb.enabled ? "On" : "Off",
      icon: "do-not-disturb",
      on: doNotDisturb.enabled,
      onToggle: () => doNotDisturb.setEnabled(!doNotDisturb.enabled),
    },
  ];
  return isDemoMode ? tiles.filter((tile) => tile.label !== "Remote access") : tiles;
}

/** The music from Files, still playing after its window closed. */
function NowPlayingCard() {
  const player = useNowPlaying();
  const song = current(player);
  if (!song) return null;
  const control = "flex size-9 items-center justify-center rounded-full text-fg hover:bg-hover [&_svg]:size-[18px]";
  return (
    <article aria-label="Now playing" className="flex items-center gap-3 rounded-[22px] bg-surface p-3 shadow-[var(--shadow-hairline)]">
      {player.coverUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- a file on this server.
        <img src={player.coverUrl} alt="" className="size-[46px] shrink-0 rounded-[14px] object-cover" />
      ) : (
        <span className="flex size-[46px] shrink-0 items-center justify-center rounded-[14px] bg-[linear-gradient(140deg,#1A66E0_0%,#6D3FD0_100%)] text-white">
          <Music className="size-5" />
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[15px] font-extrabold">{song.name.replace(/\.[^.]+$/, "")}</span>
        <span className="truncate text-[12.5px] font-semibold text-fg-2">{player.folderLabel}</span>
      </span>
      <button type="button" aria-label="Previous" className={control} onClick={() => nowPlaying.previous()}>
        <SkipBack className="fill-current" />
      </button>
      <button
        type="button"
        aria-label={player.playing ? "Pause" : "Play"}
        className="flex size-10 items-center justify-center rounded-full bg-accent-fill text-white"
        onClick={() => nowPlaying.toggle()}
      >
        {player.playing ? <Pause className="size-[18px] fill-current" /> : <Play className="ml-0.5 size-[18px] fill-current" />}
      </button>
      <button type="button" aria-label="Next" className={control} onClick={() => nowPlaying.next()}>
        <SkipForward className="fill-current" />
      </button>
      <button type="button" aria-label="Stop the music" className={control} onClick={() => nowPlaying.stop()}>
        <X />
      </button>
    </article>
  );
}

export function NotificationCenter({ className, feed, onOpenSettings, onLock, onSignOut, state = "open" }: NotificationCenterProps) {
  const { notifications, unreadCount, markAllRead, clearNotifications } = feed;
  const tiles = useTiles();
  const { data: apps } = useInstalledApps();
  // Notifications don't carry an app id; the server writes the app's name, or its id when it has none, first ("uptime-kuma is installed and running").
  const logoFor = (message: string) =>
    apps?.find((app) => message.startsWith(`${app.name} `) || message.startsWith(`${app.id} `))?.logoUrl ?? null;
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  // Opening the panel is reading it.
  useEffect(() => {
    if (unreadCount > 0) markAllRead();
    // Only on open: marking read changes unreadCount and would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section
      role="dialog"
      aria-label="Notifications and quick settings"
      data-state={state}
      className={cn(
        "homeio-anim-pop glass-panel flex w-[420px] max-w-[calc(100vw-24px)] flex-col gap-[18px] overflow-hidden rounded-[30px] p-[22px] text-fg",
        className,
      )}
    >
      <header className="flex items-end gap-3">
        <span className="flex flex-1 flex-col">
          <span className="text-[46px] leading-none font-extrabold tracking-[-0.03em] tabular-nums">
            {now.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
          </span>
          <span className="mt-1.5 text-[15px] font-semibold text-fg-2">
            {now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}
          </span>
        </span>
        <button
          type="button"
          aria-label="Settings"
          className="flex size-11 items-center justify-center rounded-full bg-surface shadow-[var(--shadow-hairline)] hover:bg-surface-2"
          onClick={() => onOpenSettings()}
        >
          <HomeioIcon name="settings" size={24} lift />
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="Power options"
            className="flex size-11 items-center justify-center rounded-full bg-surface text-fg shadow-[var(--shadow-hairline)] hover:bg-surface-2 data-[state=open]:bg-accent-fill data-[state=open]:text-white"
          >
            <Power className="size-[18px]" strokeWidth={2.4} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-[248px]">
            <DropdownMenuItem onSelect={onLock}>
              <Lock strokeWidth={2.4} />
              Lock
              <DropdownMenuShortcut>{shortcutModifier()} L</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onSignOut}>
              <LogOut strokeWidth={2.4} />
              Sign out
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onOpenSettings("power")}>
              <Power strokeWidth={2.4} />
              Restart or shut down…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      <div className="grid grid-cols-2 gap-2">
        {tiles.map((tile) => (
          <button
            key={tile.label}
            type="button"
            aria-pressed={tile.on}
            onClick={() => (tile.onToggle ? tile.onToggle() : tile.section && onOpenSettings(tile.section))}
            className={cn(
              "flex h-[66px] items-center gap-3 rounded-[22px] px-3.5 text-left shadow-[var(--shadow-hairline)] transition-[background-color,transform] duration-150 active:scale-[0.98]",
              tile.on ? "bg-accent-fill text-white" : "bg-surface text-fg hover:bg-surface-2",
            )}
          >
            <HomeioIcon name={tile.icon} size={38} lift />
            <span className="flex min-w-0 flex-col">
              <span className="text-sm font-extrabold">{tile.label}</span>
              <span className="truncate text-xs font-semibold opacity-85">{tile.detail}</span>
            </span>
          </button>
        ))}
      </div>

      <NowPlayingCard />

      <div className="mt-0.5 flex items-baseline justify-between">
        <h2 className="text-[17px] font-extrabold">Notifications</h2>
        {notifications.length > 0 ? (
          <button type="button" className="text-sm font-bold text-link hover:text-[var(--link-hover)]" onClick={clearNotifications}>
            Clear all
          </button>
        ) : null}
      </div>

      <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-1 pb-1">
        {notifications.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-10 text-center">
            <span className="animate-homeio-float flex size-14 items-center justify-center rounded-[18px] bg-surface text-fg-2 shadow-[var(--shadow-hairline)]">
              <Bell className="size-6" />
            </span>
            <span className="text-[15px] font-extrabold">You are all caught up</span>
            <span className="text-sm font-medium text-fg-2">New alerts from your apps and server land here.</span>
          </div>
        ) : (
          notifications.map((item) => (
            <article
              key={item.id}
              className="flex items-start gap-3 rounded-[22px] bg-surface p-3.5 shadow-[var(--shadow-hairline)]"
            >
              {logoFor(item.message) ? <AppTile src={logoFor(item.message)} size={42} /> : <HomeioIcon name={iconFor(item.title)} size={42} />}
              <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
                <div className="flex justify-between gap-2">
                  <span className="min-w-0 text-[15px] font-extrabold break-words">{item.title}</span>
                  <span className="shrink-0 text-xs font-semibold text-fg-3">{item.time}</span>
                </div>
                <span className="text-sm font-medium text-fg-2">{item.message}</span>
                {planAction(item.title) ? (
                  <a
                    className="mt-2 inline-flex h-[34px] items-center self-start rounded-full bg-accent-fill px-4 text-[13px] font-bold text-white hover:brightness-110"
                    href={ACCOUNT_PAGE}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {planAction(item.title)}
                  </a>
                ) : null}
              </div>
            </article>
          ))
        )}
      </div>
    </section>
  );
}
