"use client";

import { AppTile, HomeioIcon } from "@/components/icons/homeio-icon";
import type { InstalledApp, StoreCatalogSource } from "@/lib/shared/contracts/apps";
import { cn } from "@/lib/utils";

// "App Store loading" and "App Store offline" from the hard-states boards.

function Bone({ className }: { className: string }) {
  return <span aria-hidden className={cn("animate-homeio-shimmer block shrink-0 bg-surface-3", className)} />;
}

/** The store's shape in grey while the catalogue loads: sidebar, title, hero, then app cards. */
export function StoreSkeleton() {
  return (
    <div className="flex h-full gap-3.5 px-3.5 pb-3.5">
      <div className="hidden w-[220px] shrink-0 flex-col gap-3.5 px-0.5 pt-1 @2xl/storewin:flex">
        <Bone className="h-11 w-full rounded-full" />
        {["w-[70%]", "w-[55%]", "w-[62%]", "w-[48%]", "w-[58%]"].map((width) => (
          <Bone key={width} className={cn("h-4 rounded-lg", width)} />
        ))}
      </div>
      <div
        role="status"
        aria-label="Loading the app catalogue"
        className="@container/store flex min-w-0 flex-1 flex-col gap-4 overflow-hidden rounded-[24px] bg-bg px-6 py-[22px]"
      >
        <Bone className="h-[30px] w-[180px] rounded-[10px]" />
        <Bone className="h-[200px] w-full rounded-[24px]" />
        <Bone className="h-[18px] w-[240px] rounded-[9px]" />
        <div className="grid grid-cols-1 gap-2.5 @3xl/store:grid-cols-2">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="flex items-center gap-3.5 rounded-[20px] bg-surface px-4 py-3.5">
              <Bone className="size-[52px] rounded-2xl" />
              <span className="flex flex-1 flex-col gap-2">
                <Bone className="h-3.5 w-1/2 rounded-lg" />
                <Bone className="h-3 w-4/5 rounded-lg" />
              </span>
              <Bone className="h-[34px] w-[58px] rounded-full" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// What a failed fetch says when the server itself has no way out.
const NO_INTERNET = /ENOTFOUND|EAI_AGAIN|ENETUNREACH|ECONNREFUSED|ETIMEDOUT|fetch failed|getaddrinfo|could not resolve host|timed out/i;

function since(from: string | null, now: Date) {
  if (!from) return null;
  const minutes = Math.round((now.getTime() - new Date(from).getTime()) / 60_000);
  if (!Number.isFinite(minutes) || minutes < 1) return null;
  if (minutes < 60) return minutes === 1 ? "a minute" : `${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? "an hour" : `${hours} hours`;
  const days = Math.round(hours / 24);
  return days === 1 ? "a day" : `${days} days`;
}

function latest(values: (string | null)[]) {
  const times = values.flatMap((value) => (value ? [new Date(value).getTime()] : [])).filter(Number.isFinite);
  return times.length > 0 ? new Date(Math.max(...times)).toISOString() : null;
}

/** True when no enabled source answers and nothing is cached to browse. */
export function isCatalogOffline(sources: StoreCatalogSource[], appCount: number) {
  const enabled = sources.filter((source) => source.enabled);
  return appCount === 0 && enabled.length > 0 && enabled.every((source) => source.status === "error");
}

export function CatalogOffline({
  sources,
  installed,
  serverName,
  retrying,
  onRetry,
  onOpenNetworkSettings,
}: {
  sources: StoreCatalogSource[];
  installed: InstalledApp[];
  serverName: string;
  retrying: boolean;
  onRetry: () => void;
  onOpenNetworkSettings?: () => void;
}) {
  const now = new Date();
  const enabled = sources.filter((source) => source.enabled);
  const count = enabled.length;
  const lastSuccess = since(latest(enabled.map((source) => source.lastSyncedAt)), now);
  const lastTry = latest(enabled.map((source) => source.updatedAt));
  const noInternet = enabled.some((source) => source.lastError && NO_INTERNET.test(source.lastError));
  const what = count === 1 ? "its app source" : count > 1 ? `its ${count} app sources` : "the app catalogue";

  return (
    <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-4 overflow-y-auto px-6 py-[22px] text-center">
      <span className="relative size-24">
        <HomeioIcon name="app-store" size={96} className="opacity-55 grayscale" />
        <HomeioIcon name="cloud-on-demand" size={40} className="absolute -right-2.5 -bottom-2 grayscale-[0.3]" />
      </span>
      <h2 className="text-[28px] font-extrabold tracking-[-0.02em]">Can’t reach the app catalogue</h2>
      <p className="max-w-[520px] text-[15px] font-medium text-fg-2">
        Homeio has not reached {what}
        {lastSuccess ? ` for ${lastSuccess}` : ""}. Your installed apps keep running; only browsing and updates wait.
      </p>
      {noInternet || lastTry ? (
        <div className="flex flex-wrap justify-center gap-2">
          {noInternet ? (
            <span className="flex h-[30px] items-center rounded-full bg-warn-soft px-3 text-[13px] font-extrabold text-warn-ink">
              No internet from {serverName}
            </span>
          ) : null}
          {lastTry ? (
            <span className="flex h-[30px] items-center rounded-full bg-warn-soft px-3 text-[13px] font-extrabold text-warn-ink">
              Last try {new Date(lastTry).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap justify-center gap-2.5">
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="h-11 rounded-full bg-accent-fill px-5 text-[15px] font-extrabold text-white hover:brightness-110 disabled:opacity-60"
        >
          {retrying ? "Trying…" : "Try again"}
        </button>
        {onOpenNetworkSettings ? (
          <button
            type="button"
            onClick={onOpenNetworkSettings}
            className="h-11 rounded-full bg-surface-2 px-5 text-[15px] font-bold hover:bg-surface-3"
          >
            Network settings
          </button>
        ) : null}
      </div>
      {installed.length > 0 ? (
        <div className="mt-[22px] flex flex-col items-center gap-3">
          <span className="text-sm font-extrabold text-fg-2">Still on this server</span>
          <div className="flex flex-wrap justify-center gap-1">
            {installed.slice(0, 8).map((app) => (
              <span key={app.id} className="flex w-[92px] flex-col items-center gap-2 text-[13px] font-bold">
                <AppTile src={app.logoUrl ?? null} size={60} lift fallback={<HomeioIcon name="apps" size={40} />} />
                <span className="max-w-full truncate">{app.name}</span>
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
