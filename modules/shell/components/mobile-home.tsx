"use client";

import {
  ChevronRightRegular,
  HardDriveRegular,
  LockClosedRegular,
  SignOutRegular,
  WindowConsoleRegular,
} from "@fluentui/react-icons";
import { useSystemMetrics } from "@/modules/system/hooks/useSystemMetrics";

type AccountProps = { username: string };

export function MobileSettingsAccount({ username }: AccountProps) {
  const { data: snapshot } = useSystemMetrics();
  const hostname = snapshot?.hostname ?? null;
  return (
    <div className="mobile-list-group flex min-h-[4.5rem] items-center gap-3 px-3.5 py-3">
      <span aria-hidden="true" className="grid size-12 shrink-0 place-items-center rounded-full bg-primary text-lg font-bold text-primary-foreground">
        {username.slice(0, 1).toUpperCase()}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-base font-semibold">{username}</span>
        <span className="truncate text-[0.8125rem] text-muted-foreground">{hostname ? `${hostname} · Homeio` : "Homeio"}</span>
      </span>
    </div>
  );
}

type ToolsProps = {
  showTools: boolean;
  isLogoutPending: boolean;
  onOpenTerminal: () => void;
  onOpenDisks: () => void;
  onLock: () => void;
  onLogout: () => void;
};

const rowClass = "flex min-h-12 w-full cursor-pointer touch-manipulation items-center gap-3 px-3 text-left text-sm text-foreground active:bg-foreground/10 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-primary disabled:opacity-50";

/** Terminal and Disks, then Lock and Sign out, below the Settings sections. */
export function MobileSettingsTools({ showTools, isLogoutPending, onOpenTerminal, onOpenDisks, onLock, onLogout }: ToolsProps) {
  return (
    <div className="grid gap-4">
      {showTools && (
        <section>
          <h3 className="mb-2 px-1 font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">Tools</h3>
          <div className="mobile-list-group divide-y divide-[var(--mobile-divider)]">
            <button type="button" onClick={onOpenTerminal} className={rowClass}>
              <WindowConsoleRegular className="size-4 shrink-0 text-primary" aria-hidden="true" />
              <span className="min-w-0 flex-1">Terminal</span>
              <ChevronRightRegular className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </button>
            <button type="button" onClick={onOpenDisks} className={rowClass}>
              <HardDriveRegular className="size-4 shrink-0 text-primary" aria-hidden="true" />
              <span className="min-w-0 flex-1">Disks</span>
              <ChevronRightRegular className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </button>
          </div>
        </section>
      )}
      <div className="mobile-list-group grid grid-cols-2 divide-x divide-[var(--mobile-divider)]">
        <button type="button" onClick={onLock} className={`${rowClass} justify-center font-semibold`}>
          <LockClosedRegular className="size-4 shrink-0" aria-hidden="true" />Lock
        </button>
        <button type="button" disabled={isLogoutPending} onClick={onLogout} className={`${rowClass} justify-center font-semibold text-status-red`}>
          <SignOutRegular className="size-4 shrink-0" aria-hidden="true" />{isLogoutPending ? "Signing out…" : "Sign out"}
        </button>
      </div>
    </div>
  );
}
