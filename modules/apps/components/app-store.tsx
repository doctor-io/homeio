"use client";

import { ChevronLeft } from "@/components/icons/platform-icons";
import { useQueryClient } from "@tanstack/react-query";
import type { StoreAppDetail, StoreAppSummary } from "@/lib/shared/contracts/apps";
import { queryKeys } from "@/lib/shared/query-keys";
import { cn } from "@/lib/utils";
import { AppConfiguratorPanel } from "@/modules/apps/components/configurator/app-configurator-panel";
import { StoreAppAction, StoreAppCard, StoreAppGrid } from "@/modules/apps/components/store/store-app-card";
import { CustomAppPage } from "@/modules/apps/components/store/custom-app-page";
import { StoreAppPage } from "@/modules/apps/components/store/store-app-page";
import { FeaturedCard, StorePageHeader } from "@/modules/apps/components/store/store-discover";
import {
  appWebUrl,
  matchesSearch,
  weekNumber,
  type StoreView,
} from "@/modules/apps/components/store/store-model";
import { StoreSidebar } from "@/modules/apps/components/store/store-sidebar";
import { StoreSourcesPage } from "@/modules/apps/components/store/store-sources-page";
import { CatalogOffline, StoreSkeleton, isCatalogOffline } from "@/modules/apps/components/store/store-states";
import { UninstallAppDialog } from "@/modules/apps/components/uninstall-app-dialog";
import { useSharedStoreActions } from "@/modules/apps/hooks/StoreActionsContext";
import { useInstalledApps } from "@/modules/apps/hooks/useInstalledApps";
import { useStoreApp } from "@/modules/apps/hooks/useStoreApp";
import { useStoreCatalog } from "@/modules/apps/hooks/useStoreCatalog";
import { useStoreOperation } from "@/modules/apps/hooks/useStoreOperation";
import { useStoreSourceActions, useStoreSources } from "@/modules/apps/hooks/useStoreSources";
import { useSystemMetrics } from "@/modules/system/hooks/useSystemMetrics";
import { useWindowLeadingSlot } from "@/components/ui/window-leading-slot";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

const POPULAR_COUNT = 6;
const LIST_PAGE_SIZE = 40;

function viewTitle(view: StoreView) {
  switch (view.kind) {
    case "installed":
      return "Installed";
    case "updates":
      return "Updates";
    case "category":
      return view.name;
    default:
      return "All apps";
  }
}

function emptyListText(view: StoreView | "search") {
  if (view === "search") return "No app matches that search.";
  if (view.kind === "installed") return "Nothing installed yet. Apps you install appear here.";
  if (view.kind === "updates") return "Every app is up to date.";
  return "No apps here yet.";
}

export function AppStore({
  launchRequest,
  onOpenNetworkSettings,
}: {
  launchRequest?: { nonce: number; search?: string; appId?: string } | null;
  onOpenNetworkSettings?: () => void;
}) {
  const [view, setView] = useState<StoreView>({ kind: "discover" });
  const [search, setSearch] = useState("");
  const [selectedAppId, setSelectedAppId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(LIST_PAGE_SIZE);
  const [actionError, setActionError] = useState<string | null>(null);
  const [configureTemplate, setConfigureTemplate] = useState<StoreAppDetail | null>(null);
  const [uninstallTarget, setUninstallTarget] = useState<StoreAppSummary | null>(null);
  const [uninstallError, setUninstallError] = useState<string | null>(null);
  const [uninstallPending, setUninstallPending] = useState(false);
  const [removingCustom, setRemovingCustom] = useState(false);

  const queryClient = useQueryClient();
  const leadingSlot = useWindowLeadingSlot();
  const checkedUpdatesRef = useRef(false);

  const { operationsByApp, installApp, updateApp, uninstallApp } = useSharedStoreActions();
  const catalogQuery = useStoreCatalog();
  const sourcesQuery = useStoreSources();
  const installedQuery = useInstalledApps();
  const { refreshSource } = useStoreSourceActions();
  const { data: metrics } = useSystemMetrics();
  const [retrying, setRetrying] = useState(false);

  const catalog = catalogQuery.data;
  const apps = useMemo(() => catalog?.apps ?? [], [catalog]);
  const appById = useMemo(() => new Map(apps.map((app) => [app.id, app])), [apps]);
  const installedById = useMemo(
    () => new Map((installedQuery.data ?? []).map((app) => [app.id, app])),
    [installedQuery.data],
  );
  const sources = sourcesQuery.data ?? catalog?.sources ?? [];
  const updates = useMemo(() => apps.filter((app) => app.status === "installed" && app.updateAvailable), [apps]);
  const categories = useMemo(
    () => (catalog?.categories ?? []).filter((category) => category.appCount > 0),
    [catalog?.categories],
  );

  const featured = useMemo(
    () => (catalog?.featuredAppIds ?? []).map((id) => appById.get(id)).filter((app): app is StoreAppSummary => Boolean(app)),
    [appById, catalog?.featuredAppIds],
  );
  // One featured app a week, picked among those not installed yet.
  const hero = useMemo(() => {
    const candidates = featured.filter((app) => app.status === "not_installed");
    const pool = candidates.length > 0 ? candidates : featured;
    return pool.length > 0 ? pool[weekNumber(new Date()) % pool.length] : null;
  }, [featured]);
  const popular = useMemo(() => featured.filter((app) => app.id !== hero?.id).slice(0, POPULAR_COUNT), [featured, hero]);

  const searching = search.trim().length > 0;
  const listApps = useMemo(() => {
    if (searching) return apps.filter((app) => matchesSearch(app, search));
    switch (view.kind) {
      case "installed":
        return apps.filter((app) => app.status !== "not_installed");
      case "updates":
        return updates;
      case "category":
        return apps.filter((app) => app.categories.includes(view.name));
      default:
        return apps;
    }
  }, [apps, search, searching, updates, view]);

  const selectedSummary = selectedAppId ? appById.get(selectedAppId) ?? null : null;
  const detailQuery = useStoreApp(selectedAppId);
  const selectedOperationId = selectedAppId ? operationsByApp[selectedAppId]?.operationId ?? null : null;
  const operationQuery = useStoreOperation(selectedOperationId);
  const selectedOperation =
    (selectedAppId ? operationsByApp[selectedAppId] : undefined) ??
    (operationQuery.operation
      ? {
          operationId: operationQuery.operation.id,
          appId: operationQuery.operation.appId,
          action: operationQuery.operation.action,
          status: operationQuery.operation.status,
          progressPercent: operationQuery.operation.progressPercent,
          step: operationQuery.operation.currentStep,
          message: operationQuery.operation.errorMessage,
        }
      : undefined);

  // Opening the store asks the server whether installed apps have updates.
  useEffect(() => {
    if (checkedUpdatesRef.current) return;
    checkedUpdatesRef.current = true;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/v1/store/check-updates", { method: "POST", cache: "no-store" });
        if (!response.ok || cancelled) return;
        await Promise.allSettled([
          queryClient.invalidateQueries({ queryKey: queryKeys.storeCatalog }),
          queryClient.invalidateQueries({ queryKey: queryKeys.installedApps }),
        ]);
      } catch {
        // Best effort: the badges just stay as they were.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [queryClient]);

  // The launcher can open the store on a search or straight on an app.
  const [handledLaunch, setHandledLaunch] = useState<number | null>(null);
  if (launchRequest && launchRequest.nonce !== handledLaunch) {
    setHandledLaunch(launchRequest.nonce);
    setView({ kind: "discover" });
    setSearch(launchRequest.search ?? "");
    setSelectedAppId(launchRequest.appId ?? null);
    setActionError(null);
  }

  function navigate(next: StoreView) {
    setView(next);
    setSearch("");
    setSelectedAppId(null);
    setSidebarOpen(false);
    setVisibleCount(LIST_PAGE_SIZE);
    setActionError(null);
  }

  function showApp(appId: string) {
    setSelectedAppId(appId);
    setActionError(null);
  }

  async function run(action: () => Promise<unknown>, fallback: string) {
    setActionError(null);
    try {
      await action();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : fallback);
    }
  }

  /** Get and Install open the app page, where the install shows its steps. */
  function getApp(app: StoreAppSummary) {
    showApp(app.id);
    void run(() => installApp({ appId: app.id, webUiPort: app.webUiPort ?? undefined }), "The install didn’t start.");
  }

  async function retryCatalog() {
    setRetrying(true);
    // Each enabled source is asked again; one that still fails just stays failed.
    await Promise.allSettled(
      sources.filter((source) => source.enabled).map((source) => refreshSource.mutateAsync(source.id)),
    );
    await catalogQuery.refetch();
    setRetrying(false);
  }

  function retryOnPort(app: StoreAppSummary, port: number) {
    void run(() => installApp({ appId: app.id, webUiPort: port }), "The install didn’t start.");
  }

  function update(app: StoreAppSummary) {
    void run(() => updateApp({ appId: app.id }), "The update didn’t start.");
  }

  async function removeCustomApp(app: StoreAppSummary) {
    setActionError(null);
    setRemovingCustom(true);
    try {
      const response = await fetch(`/api/v1/store/custom-apps/${encodeURIComponent(app.id)}`, { method: "DELETE" });
      if (!response.ok) {
        const json = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(json.error ?? `Couldn’t remove the app (${response.status})`);
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.storeCatalog }),
        queryClient.invalidateQueries({ queryKey: queryKeys.installedApps }),
      ]);
      setSelectedAppId(null);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Couldn’t remove the app.");
    } finally {
      setRemovingCustom(false);
    }
  }

  async function confirmUninstall(input: { deleteData: boolean }) {
    if (!uninstallTarget) return;
    setUninstallError(null);
    setUninstallPending(true);
    try {
      await uninstallApp({ appId: uninstallTarget.id, removeVolumes: input.deleteData });
      setUninstallTarget(null);
    } catch (error) {
      setUninstallError(error instanceof Error ? error.message : "The uninstall didn’t start.");
    } finally {
      setUninstallPending(false);
    }
  }

  const actionFor = (app: StoreAppSummary) => (
    <StoreAppAction
      app={app}
      operation={operationsByApp[app.id]}
      openUrl={appWebUrl(app, installedById.get(app.id))}
      onGet={() => getApp(app)}
      onUpdate={() => update(app)}
      onShow={() => showApp(app.id)}
    />
  );

  const card = (app: StoreAppSummary) => (
    <StoreAppCard key={app.id} app={app} action={actionFor(app)} onShow={() => showApp(app.id)} />
  );

  const openSidebar = () => setSidebarOpen(true);

  function renderPage() {
    if (selectedAppId) {
      const shown = selectedSummary ?? detailQuery.data ?? null;
      const backButton = (
        <button
          type="button"
          aria-label={`Back to ${searching ? "the results" : view.kind === "discover" ? "Discover" : viewTitle(view)}`}
          onClick={() => setSelectedAppId(null)}
          className="flex size-[34px] shrink-0 items-center justify-center rounded-full bg-window-control text-fg transition-colors hover:bg-pressed"
        >
          <ChevronLeft className="size-4" strokeWidth={2.6} />
        </button>
      );
      return (
        <>
          {/* In a window the Back button sits in the title bar, as on the canvas. */}
          {leadingSlot ? createPortal(backButton, leadingSlot) : <div className="px-7 pt-5">{backButton}</div>}
          <StoreAppPage
            app={shown}
            detail={detailQuery.data}
            isLoading={detailQuery.isLoading}
            operation={selectedOperation}
            openUrl={shown ? appWebUrl(shown, installedById.get(shown.id)) : null}
            actionError={actionError}
            removingCustom={removingCustom}
            onBack={() => setSelectedAppId(null)}
            onInstall={() => shown && getApp(shown)}
            onConfigure={() => detailQuery.data && setConfigureTemplate(detailQuery.data)}
            onUpdate={() => shown && update(shown)}
            onUninstall={() => shown && setUninstallTarget(shown)}
            onRemoveCustom={() => shown && void removeCustomApp(shown)}
            onRetryOnPort={(port) => shown && retryOnPort(shown, port)}
            ownerName={(appId) => installedById.get(appId)?.name ?? appById.get(appId)?.name ?? appId}
            takenPorts={(installedQuery.data ?? []).flatMap((entry) => (entry.webUiPort ? [entry.webUiPort] : []))}
          />
        </>
      );
    }

    if (!searching && view.kind === "sources") {
      return (
        <StoreSourcesPage
          sources={sources}
          apps={apps}
          isLoading={sourcesQuery.isLoading}
          error={sourcesQuery.error instanceof Error ? sourcesQuery.error.message : null}
          onOpenSidebar={openSidebar}
        />
      );
    }

    if (!searching && view.kind === "custom") {
      return <CustomAppPage onOpenSidebar={openSidebar} onStarted={showApp} />;
    }

    if ((catalogQuery.isError && !catalog) || isCatalogOffline(sources, apps.length)) {
      return (
        <CatalogOffline
          sources={sources}
          installed={installedQuery.data ?? []}
          serverName={metrics?.hostname ?? "this server"}
          retrying={retrying}
          onRetry={() => void retryCatalog()}
          onOpenNetworkSettings={onOpenNetworkSettings}
        />
      );
    }

    if (!searching && view.kind === "discover") {
      return (
        <div className="flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto p-[22px]">
          <StorePageHeader title="Discover" onOpenSidebar={openSidebar} />
          {actionError ? <ErrorLine message={actionError} /> : null}
          {hero ? (
            <FeaturedCard
              app={hero}
              onDetails={() => showApp(hero.id)}
              action={
                hero.status === "not_installed" && !operationsByApp[hero.id] ? (
                  <button
                    type="button"
                    onClick={() => getApp(hero)}
                    className="h-11 rounded-full bg-accent-fill px-6 text-[15px] font-extrabold text-white hover:brightness-110"
                  >
                    Install
                  </button>
                ) : (
                  actionFor(hero)
                )
              }
            />
          ) : null}
          {popular.length > 0 ? (
            <>
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-lg font-extrabold">Popular with Homeio users</h2>
                <button type="button" onClick={() => navigate({ kind: "all" })} className="text-sm font-bold text-link hover:underline">
                  See all
                </button>
              </div>
              <StoreAppGrid label="Popular with Homeio users">{popular.map(card)}</StoreAppGrid>
            </>
          ) : null}
        </div>
      );
    }

    const shownApps = listApps.slice(0, visibleCount);
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto p-[22px]">
        <StorePageHeader
          title={searching ? `Results for “${search.trim()}”` : viewTitle(view)}
          subtitle={listApps.length === 1 ? "1 app" : `${listApps.length} apps`}
          onOpenSidebar={openSidebar}
        />
        {actionError ? <ErrorLine message={actionError} /> : null}
        {listApps.length === 0 ? (
          <p className="py-10 text-center text-[15px] font-semibold text-fg-2">{emptyListText(searching ? "search" : view)}</p>
        ) : (
          <StoreAppGrid label={searching ? "Search results" : viewTitle(view)}>{shownApps.map(card)}</StoreAppGrid>
        )}
        {listApps.length > shownApps.length ? (
          <button
            type="button"
            onClick={() => setVisibleCount((count) => count + LIST_PAGE_SIZE)}
            className="h-11 self-center rounded-full bg-surface-2 px-5 text-[15px] font-bold hover:bg-surface-3"
          >
            Show more apps
          </button>
        ) : null}
      </div>
    );
  }

  if (catalogQuery.isLoading && !catalog) {
    return (
      <div className="@container/storewin h-full font-sans text-fg">
        <StoreSkeleton />
      </div>
    );
  }

  return (
    <div className="@container/storewin flex h-full gap-3.5 px-3.5 pb-3.5 font-sans text-fg">
      {/* Hidden rather than unmounted on an app page, so its icons don't reload. */}
      <div
        className={cn(
          "min-h-0",
          selectedAppId ? "hidden" : sidebarOpen ? "flex w-full @2xl/storewin:w-auto" : "hidden @2xl/storewin:flex",
        )}
      >
          <StoreSidebar
            className={sidebarOpen ? "w-full @2xl/storewin:w-[220px]" : undefined}
            view={view}
            search={search}
            appCount={apps.length}
            installedCount={installedQuery.data?.length ?? 0}
            updateCount={updates.length}
            sourceCount={sources.length}
            categories={categories}
            onSearch={(value) => {
              setSearch(value);
              setVisibleCount(LIST_PAGE_SIZE);
              if (value.trim()) setSidebarOpen(false);
            }}
            onNavigate={navigate}
          />
      </div>
      <main
        className={cn(
          "@container/store relative min-w-0 flex-1 flex-col overflow-hidden rounded-[24px] bg-bg",
          sidebarOpen && !selectedAppId ? "hidden @2xl/storewin:flex" : "flex",
        )}
      >
        {renderPage()}
        {configureTemplate ? (
          <div className="homeio-anim-overlay absolute inset-0 z-20 flex items-center justify-center bg-scrim p-4 backdrop-blur-[4px]" data-state="open">
            <div className="relative h-full max-h-[640px] w-full max-w-[980px] overflow-hidden rounded-[28px] bg-surface shadow-[var(--shadow-panel)]">
              <AppConfiguratorPanel
                context="catalog_install"
                template={configureTemplate}
                actions={{ installApp }}
                onClose={() => setConfigureTemplate(null)}
              />
            </div>
          </div>
        ) : null}
      </main>
      <UninstallAppDialog
        open={Boolean(uninstallTarget)}
        appName={uninstallTarget?.name ?? null}
        logoUrl={uninstallTarget?.logoUrl ?? null}
        isSubmitting={uninstallPending}
        error={uninstallError}
        onOpenChange={(open) => {
          if (!open) {
            setUninstallTarget(null);
            setUninstallError(null);
          }
        }}
        onConfirm={confirmUninstall}
      />
    </div>
  );
}

function ErrorLine({ message }: { message: string }) {
  return (
    <p role="alert" className="rounded-[16px] bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink">
      {message}
    </p>
  );
}
