"use client";

import { AppTile, HomeioIcon } from "@/components/icons/homeio-icon";
import { Loader2 } from "@/components/icons/platform-icons";
import type { StoreAppSummary } from "@/lib/shared/contracts/apps";
import { cn } from "@/lib/utils";
import type { AppOperationState } from "@/modules/apps/hooks/useStoreActions";
import { isOperationBusy } from "@/modules/apps/components/store/store-model";
import { useState } from "react";

/** A store logo on its white squircle; the Apps glyph stands in when the logo will not load. */
export function StoreLogo({ app, size, lift }: { app: Pick<StoreAppSummary, "logoUrl">; size: number; lift?: boolean }) {
  const [failed, setFailed] = useState(false);
  const src = app.logoUrl && !failed ? app.logoUrl : null;
  return (
    <AppTile
      src={src}
      size={size}
      lift={lift}
      onError={() => setFailed(true)}
      fallback={<HomeioIcon name="apps" size={Math.round(size * 0.65)} />}
    />
  );
}

const SMALL_PILL = "flex h-9 shrink-0 items-center gap-1.5 rounded-full px-[18px] text-sm font-extrabold whitespace-nowrap transition-colors disabled:opacity-60";

/** Get, Open, Start, Update or the progress of what is running — the one thing a card offers. */
export function StoreAppAction({
  app,
  operation,
  openUrl,
  onGet,
  onUpdate,
  onShow,
  onStart,
}: {
  app: StoreAppSummary;
  operation?: AppOperationState;
  openUrl: string | null;
  /** Set when the app is stopped: it has no page to open until it is started. */
  onStart?: () => void;
  onGet: () => void;
  onUpdate: () => void;
  onShow: () => void;
}) {
  if (isOperationBusy(operation)) {
    return (
      <button type="button" onClick={onShow} className={cn(SMALL_PILL, "bg-accent-soft text-accent-ink")}>
        <Loader2 className="size-4 animate-spin" />
        {operation!.progressPercent}%
      </button>
    );
  }
  if (operation?.status === "error" || app.status === "error") {
    return (
      <button type="button" onClick={onShow} className={cn(SMALL_PILL, "bg-danger-soft text-danger-ink")}>
        Failed
      </button>
    );
  }
  if (app.status === "installed") {
    if (app.updateAvailable) {
      return (
        <button type="button" onClick={onUpdate} className={cn(SMALL_PILL, "bg-accent-soft text-accent-ink hover:brightness-95")}>
          Update
        </button>
      );
    }
    if (onStart) {
      return (
        <button type="button" onClick={onStart} className={cn(SMALL_PILL, "bg-surface-2 text-fg hover:bg-surface-3")}>
          Start
        </button>
      );
    }
    return openUrl ? (
      <a href={openUrl} target="_blank" rel="noreferrer" className={cn(SMALL_PILL, "bg-surface-2 text-fg hover:bg-surface-3")}>
        Open
      </a>
    ) : (
      <span className={cn(SMALL_PILL, "bg-surface-2 text-fg-2")}>Installed</span>
    );
  }
  if (app.status !== "not_installed") {
    return (
      <button type="button" onClick={onShow} className={cn(SMALL_PILL, "bg-accent-soft text-accent-ink")}>
        <Loader2 className="size-4 animate-spin" />
      </button>
    );
  }
  return (
    <button type="button" onClick={onGet} className={cn(SMALL_PILL, "bg-accent-soft text-accent-ink hover:brightness-95")}>
      Get
    </button>
  );
}

/** "Popular with Homeio users" card: logo, name, one line, and its action. */
export function StoreAppCard({
  app,
  action,
  onShow,
}: {
  app: StoreAppSummary;
  action: React.ReactNode;
  onShow: () => void;
}) {
  return (
    <article
      className="relative flex items-center gap-3.5 rounded-[22px] bg-surface px-4 py-3.5 shadow-[var(--shadow-hairline)] transition-shadow hover:shadow-[var(--shadow-float)]"
      style={{ contentVisibility: "auto", containIntrinsicSize: "84px" }}
    >
      {/* The card opens the app page; the action is a sibling so it keeps its own click. */}
      <button
        type="button"
        onClick={onShow}
        aria-label={`View details for ${app.name}`}
        className="flex min-w-0 flex-1 items-center gap-3.5 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 rounded-[17px]"
      >
        <StoreLogo app={app} size={56} lift />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-base font-extrabold">{app.name}</span>
          <span className="truncate text-[13px] font-medium text-fg-2">{app.tagline ?? app.description}</span>
        </span>
      </button>
      {action}
    </article>
  );
}

export function StoreAppGrid({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={label} className="grid grid-cols-1 gap-2.5 @3xl/store:grid-cols-2">
      {children}
    </div>
  );
}
