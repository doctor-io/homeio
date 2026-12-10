"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { formatBytesCompact } from "@/lib/client/format";
import { StoreAppAction, StoreLogo } from "@/modules/apps/components/store/store-app-card";
import { appWebUrl, pickStarters } from "@/modules/apps/components/store/store-model";
import { useSharedStoreActions } from "@/modules/apps/hooks/StoreActionsContext";
import { useStoreCatalog } from "@/modules/apps/hooks/useStoreCatalog";
import { useSystemMetrics } from "@/modules/system/hooks/useSystemMetrics";
import { queryKeys } from "@/lib/shared/query-keys";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";

/** "Brand-new server, nothing installed": a first handful of apps, right on the desktop. */
export function EmptyDesktop({
  onOpenStore,
  onRestore,
}: {
  onOpenStore: (appId?: string) => void;
  onRestore: () => void;
}) {
  const { data: user } = useCurrentUser();
  const { data: catalog } = useStoreCatalog();
  const { data: metrics } = useSystemMetrics();
  const { operationsByApp, installApp, updateApp } = useSharedStoreActions();
  // Picked once per catalogue, so a tile doesn't vanish the moment its install starts.
  const starters = useMemo(
    () => (catalog ? pickStarters(catalog.apps, catalog.recommendedAppIds) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [catalog?.apps.length],
  );
  const shown = starters.map((app) => catalog?.apps.find((entry) => entry.id === app.id) ?? app);
  // Setup can leave installs running that this page didn't start, so it never hears
  // them finish: re-read the installed list while the card is up.
  // ponytail: 10 s poll while empty; an "active operations" feed would make it instant.
  const queryClient = useQueryClient();
  useEffect(() => {
    const timer = setInterval(() => void queryClient.invalidateQueries({ queryKey: queryKeys.installedApps }), 10_000);
    return () => clearInterval(timer);
  }, [queryClient]);
  const name = user?.username ? user.username.charAt(0).toUpperCase() + user.username.slice(1) : null;
  const free = metrics?.storage ? formatBytesCompact(metrics.storage.availableBytes, 0) : null;

  return (
    <section
      aria-label="Your server is ready"
      className="glass-panel animate-homeio-in pointer-events-auto flex w-[min(780px,calc(100vw-32px))] flex-col gap-5 rounded-[32px] px-9 pt-[34px] pb-[30px] font-sans text-fg"
    >
      <div className="flex items-center gap-[18px]">
        <HomeioIcon name="homeio-box" size={84} className="animate-homeio-float" />
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-[32px] leading-tight font-extrabold tracking-[-0.02em]">
            Your server is ready{name ? `, ${name}` : ""}
          </h1>
          <span className="text-[15px] font-medium text-fg-2">
            No app from the App Store yet. Start with one of these, or browse all {catalog?.apps.length ?? ""}.
          </span>
        </div>
      </div>
      {shown.length > 0 ? (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {shown.map((app) => (
            <div key={app.id} className="flex items-center gap-3 rounded-[20px] bg-surface px-3.5 py-3 shadow-[var(--shadow-hairline)]">
              <button type="button" onClick={() => onOpenStore(app.id)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
                <StoreLogo app={app} size={46} lift />
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-[15px] font-extrabold">{app.name}</span>
                  <span className="truncate text-[13px] font-semibold text-fg-2">{app.tagline ?? app.categories[0] ?? app.description}</span>
                </span>
              </button>
              <StoreAppAction
                app={app}
                operation={operationsByApp[app.id]}
                openUrl={appWebUrl(app)}
                onGet={() => void installApp({ appId: app.id, webUiPort: app.webUiPort ?? undefined }).catch(() => onOpenStore(app.id))}
                onUpdate={() => void updateApp({ appId: app.id })}
                onShow={() => onOpenStore(app.id)}
              />
            </div>
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-3.5">
        <button
          type="button"
          onClick={() => onOpenStore()}
          className="h-[52px] rounded-full bg-accent-fill px-5 text-[15px] font-extrabold text-white hover:brightness-110"
        >
          Open App Store
        </button>
        <button type="button" onClick={onRestore} className="text-sm font-bold text-link hover:underline">
          Restore apps from a backup
        </button>
        <span className="flex-1" />
        {free ? <span className="text-[13px] font-semibold text-fg-2">{free} free on the data disk</span> : null}
      </div>
    </section>
  );
}
