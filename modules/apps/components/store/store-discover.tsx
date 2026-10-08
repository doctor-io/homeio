"use client";

import { Menu } from "@/components/icons/platform-icons";
import type { StoreAppSummary } from "@/lib/shared/contracts/apps";
import { StoreLogo } from "@/modules/apps/components/store/store-app-card";

/** The title row of every store page; narrow windows get the menu button for the sidebar. */
export function StorePageHeader({
  title,
  subtitle,
  onOpenSidebar,
  children,
}: {
  title: string;
  subtitle?: string;
  onOpenSidebar: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-end gap-3">
      <button
        type="button"
        aria-label="Show the store menu"
        onClick={onOpenSidebar}
        className="flex size-[34px] shrink-0 items-center justify-center rounded-full bg-surface-2 text-fg hover:bg-surface-3 @2xl/storewin:hidden"
      >
        <Menu className="size-4" />
      </button>
      <div className="flex min-w-[min(100%,240px)] flex-1 flex-col gap-0.5">
        {subtitle ? <span className="truncate text-[13px] font-bold text-fg-2">{subtitle}</span> : null}
        <h1 className="truncate text-[32px] leading-tight font-extrabold tracking-[-0.02em]">{title}</h1>
      </div>
      {children}
    </div>
  );
}

/** "Featured this week": one app, large, with Install and Details. */
export function FeaturedCard({
  app,
  action,
  onDetails,
}: {
  app: StoreAppSummary;
  action: React.ReactNode;
  onDetails: () => void;
}) {
  return (
    <article
      aria-label={`Featured: ${app.name}`}
      className="flex shrink-0 items-center gap-7 rounded-[26px] bg-ok-soft px-[30px] py-[26px]"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <span className="text-sm font-extrabold text-ok-ink">Featured this week</span>
        <h2 className="text-[30px] leading-tight font-extrabold tracking-[-0.02em]">{app.name}</h2>
        <p className="line-clamp-3 max-w-[460px] text-base font-medium text-fg-2">{app.tagline ?? app.description}</p>
        <div className="mt-1.5 flex flex-wrap gap-2.5">
          {action}
          <button
            type="button"
            onClick={onDetails}
            className="h-11 rounded-full bg-surface/80 px-5 text-[15px] font-bold text-fg transition-colors hover:bg-surface"
          >
            Details
          </button>
        </div>
      </div>
      <span className="hidden shrink-0 rounded-[44px] shadow-[0_12px_30px_rgba(27,127,75,0.2)] @2xl/store:block">
        <StoreLogo app={app} size={150} />
      </span>
    </article>
  );
}
