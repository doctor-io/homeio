"use client";

import { isElevationCancelled } from "@/modules/auth/elevation/elevation-error";
import { ChevronLeft, Plus, Search, X } from "@/components/icons/platform-icons";
import { useQueryClient } from "@tanstack/react-query";
import type { StoreAppDetail, StoreAppSummary } from "@/lib/shared/contracts/apps";
import { queryKeys } from "@/lib/shared/query-keys";
import { cn } from "@/lib/utils";
import { AppConfiguratorPanel } from "@/modules/apps/components/configurator/app-configurator-panel";
import { StoreAppAction, StoreAppCard, StoreAppGrid } from "@/modules/apps/components/store/store-app-card";
import { CustomAppPage } from "@/modules/apps/components/store/custom-app-page";
import { StoreAppPage } from "@/modules/apps/components/store/store-app-page";
import {
  CategoryChips,
  CollectionBanner,
  FeaturedCarousel,
  ListPanel,
  SectionTitle,
  StorePageHeader,
  TallCards,
} from "@/modules/apps/components/store/store-discover";
import {
  appWebUrl,
  isSameView,
  searchApps,
  pickedThenTurned,
  weekNumber,
  type StoreView,
} from "@/modules/apps/components/store/store-model";
import { StoreSourcesPage } from "@/modules/apps/components/store/store-sources-page";
import { CatalogOffline, StoreSkeleton, isCatalogOffline } from "@/modules/apps/components/store/store-states";
import { UninstallAppDialog } from "@/modules/apps/components/uninstall-app-dialog";
import { useSharedStoreActions } from "@/modules/apps/hooks/StoreActionsContext";
import { useInstalledApps } from "@/modules/apps/hooks/useInstalledApps";
import { isAppDown } from "@/modules/apps/lib/app-status";
import { toast } from "sonner";
import { useStoreApp } from "@/modules/apps/hooks/useStoreApp";
import { useStoreCatalog } from "@/modules/apps/hooks/useStoreCatalog";
import { useStoreOperation } from "@/modules/apps/hooks/useStoreOperation";
import { useStoreSourceActions, useStoreSources } from "@/modules/apps/hooks/useStoreSources";
import { useSystemMetrics } from "@/modules/system/hooks/useSystemMetrics";
import { useWindowHeaderSlots } from "@/components/ui/window-leading-slot";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

const BANNER_COUNT = 5;
const POPULAR_COUNT = 7;
const LIST_COUNT = 9;
// The collection under the list, from the "further down Discover" board: one
// theme a category can fill, shown when the catalogue has enough apps for it.
const COLLECTION = {
  category: "Media",
  title: "Your films, music and books, at home.",
  text: "Stream what you own to every screen in the house, and away from it, without a subscription.",
};
const LIST_PAGE_SIZE = 40;
/** Under this the title bar has no room for the tabs beside the search: they get a row of their own. */
const NARROW_WIDTH = 900;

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
  const [narrow, setNarrow] = useState(false);
  // In a narrow window the search is a button until it is wanted.
  const [searchOpen, setSearchOpen] = useState(false);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const [selectedAppId, setSelectedAppId] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(LIST_PAGE_SIZE);
  const [actionError, setActionError] = useState<string | null>(null);
  const [configureTemplate, setConfigureTemplate] = useState<StoreAppDetail | null>(null);
  const [uninstallTarget, setUninstallTarget] = useState<StoreAppSummary | null>(null);
  const [uninstallError, setUninstallError] = useState<string | null>(null);
  const [uninstallPending, setUninstallPending] = useState(false);
  const [removingCustom, setRemovingCustom] = useState(false);

  const queryClient = useQueryClient();
  const slots = useWindowHeaderSlots();
  const leadingSlot = slots.leading;
  const measureRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    const observer = new ResizeObserver(() => setNarrow(node.offsetWidth < NARROW_WIDTH));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const checkedUpdatesRef = useRef(false);

  const { operationsByApp, installApp, updateApp, uninstallApp, startApp } = useSharedStoreActions();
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
  // Installed apps the catalogue no longer has (their source was removed or
  // changed): still listed under Installed, from what the server kept of them.
  const orphans = useMemo(
    () =>
      (installedQuery.data ?? [])
        .filter((installed) => !appById.has(installed.id))
        .map(
          (installed): StoreAppSummary => ({
            id: installed.id,
            name: installed.name,
            tagline: "Installed from a source you no longer use",
            description: "",
            platform: "",
            categories: [],
            logoUrl: installed.logoUrl ?? null,
            heroImageUrl: null,
            repositoryUrl: "",
            stackFile: "",
            status: "installed",
            webUiPort: installed.webUiPort ?? null,
            updateAvailable: false,
            sourceId: "",
            sourceName: "No longer in your sources",
            sourceKind: "remote",
          }),
        ),
    [appById, installedQuery.data],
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
  // The banners: featured apps not installed yet first, the order turning
  // each week so the first banner changes on its own.
  const banners = useMemo(() => {
    const fresh = featured.filter((app) => app.status === "not_installed");
    const start = fresh.length > 0 ? weekNumber(new Date()) % fresh.length : 0;
    const turned = [...fresh.slice(start), ...fresh.slice(0, start)];
    return [...turned, ...featured.filter((app) => !fresh.includes(app))].slice(0, BANNER_COUNT);
  }, [featured]);
  const recommended = useMemo(
    () => (catalog?.recommendedAppIds ?? []).map((id) => appById.get(id)).filter((app): app is StoreAppSummary => Boolean(app)),
    [appById, catalog?.recommendedAppIds],
  );
  const popular = useMemo(() => {
    const rest = [...featured, ...recommended].filter((app) => !banners.includes(app));
    return [...new Set([...rest, ...banners])].slice(0, POPULAR_COUNT);
  }, [banners, featured, recommended]);
  const listed = useMemo(() => {
    const pool = [...recommended, ...apps].filter((app) => !popular.includes(app));
    return [...new Set(pool)].slice(0, LIST_COUNT);
  }, [apps, popular, recommended]);
  const collection = useMemo(
    () =>
      pickedThenTurned(
        apps.filter((app) => app.categories.includes(COLLECTION.category)),
        recommended,
        weekNumber(new Date()),
      ),
    [apps, recommended],
  );

  const searching = search.trim().length > 0;
  const listApps = useMemo(() => {
    if (searching) return searchApps(apps, search);
    switch (view.kind) {
      case "installed":
        return [...apps.filter((app) => app.status !== "not_installed"), ...orphans];
      case "updates":
        return updates;
      case "category":
        return apps.filter((app) => app.categories.includes(view.name));
      default:
        return apps;
    }
  }, [apps, orphans, search, searching, updates, view]);

  const selectedSummary = selectedAppId
    ? appById.get(selectedAppId) ?? orphans.find((app) => app.id === selectedAppId) ?? null
    : null;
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
    setSearchOpen(false);
    setSelectedAppId(null);
    setVisibleCount(LIST_PAGE_SIZE);
    setActionError(null);
  }

  function clearSearch() {
    setSearch("");
    if (!narrow) return;
    setSearchOpen(false);
    // The field leaves with its cross: the focus goes back to the button that opened it.
    requestAnimationFrame(() => searchButtonRef.current?.focus());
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
      // Closing the password prompt is a "no", not a failure.
      if (!isElevationCancelled(error)) setUninstallError(error instanceof Error ? error.message : "The uninstall didn’t start.");
    } finally {
      setUninstallPending(false);
    }
  }

  /** How to start an app that is installed but stopped; undefined for any other. */
  function starter(app: StoreAppSummary) {
    const installed = installedById.get(app.id);
    if (!installed || !isAppDown(installed)) return undefined;
    return () =>
      void startApp(app.id).catch((error: unknown) => toast.error(error instanceof Error ? error.message : "The app didn’t start."));
  }

  const actionFor = (app: StoreAppSummary) => (
    <StoreAppAction
      app={app}
      operation={operationsByApp[app.id]}
      openUrl={appWebUrl(app, installedById.get(app.id))}
      onGet={() => getApp(app)}
      onUpdate={() => update(app)}
      onShow={() => showApp(app.id)}
      onStart={starter(app)}
    />
  );

  const card = (app: StoreAppSummary) => (
    <StoreAppCard key={app.id} app={app} action={actionFor(app)} onShow={() => showApp(app.id)} />
  );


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
            onStart={shown ? starter(shown) : undefined}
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
        />
      );
    }

    if (!searching && view.kind === "custom") {
      return <CustomAppPage onStarted={showApp} />;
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

    const chips = (
      <CategoryChips
        categories={categories}
        active={view.kind === "category" ? view.name : null}
        onPick={(name) => navigate(name ? { kind: "category", name } : { kind: "all" })}
      />
    );

    if (!searching && view.kind === "discover") {
      const show = (app: StoreAppSummary) => showApp(app.id);
      return (
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-[22px] pt-[18px] pb-[22px]">
          {chips}
          {actionError ? <ErrorLine message={actionError} /> : null}
          <FeaturedCarousel
            apps={banners}
            onShow={show}
            renderAction={(app) =>
              app.status === "not_installed" && !operationsByApp[app.id] ? (
                <button
                  type="button"
                  onClick={() => getApp(app)}
                  className="h-11 rounded-full bg-white px-6 text-[15px] font-extrabold text-[#111318] transition-colors hover:bg-white/90"
                >
                  Get
                </button>
              ) : (
                actionFor(app)
              )
            }
          />
          {popular.length > 0 ? (
            <section aria-label="Popular on Homeio servers" className="flex shrink-0 flex-col gap-3">
              <SectionTitle title="Popular on Homeio servers" onSeeAll={() => navigate({ kind: "all" })} />
              <TallCards apps={popular} onShow={show} />
            </section>
          ) : null}
          {listed.length > 0 ? (
            <ListPanel title="Recommended" apps={listed} renderAction={actionFor} onShow={show} onSeeAll={() => navigate({ kind: "all" })} />
          ) : null}
          {collection.length >= 3 ? (
            <CollectionBanner
              label="Collection"
              title={COLLECTION.title}
              text={COLLECTION.text}
              apps={collection.slice(0, 6)}
              total={collection.length}
              onBrowse={() => navigate({ kind: "category", name: COLLECTION.category })}
              onShow={show}
            />
          ) : null}
        </div>
      );
    }

    const shownApps = listApps.slice(0, visibleCount);
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto p-[22px]">
        {!searching && (view.kind === "all" || view.kind === "category") ? chips : null}
        <StorePageHeader
          title={searching ? `Results for “${search.trim()}”` : viewTitle(view)}
          subtitle={listApps.length === 1 ? "1 app" : `${listApps.length} apps`}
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

  const tabs: { view: StoreView; label: string; count?: number; news?: boolean }[] = [
    { view: { kind: "discover" }, label: "Discover" },
    { view: { kind: "installed" }, label: "Installed", count: installedQuery.data?.length ?? 0 },
    { view: { kind: "updates" }, label: "Updates", count: updates.length, news: true },
    { view: { kind: "sources" }, label: "Sources" },
  ];
  // From the refreshed boards: the places as tabs in the title bar, as in
  // Monitor, with search and Custom app on their right. No side column.
  // In a narrow window (T1 to T4) the tabs go under the title bar, all four in sight.
  const sections = (
    <nav aria-label="App Store sections" className={cn("flex shrink-0 gap-0.5 rounded-[22px] bg-window-control p-1", narrow && "mb-2.5")}>
      {tabs.map((tab) => {
        const active = !searching && isSameView(view, tab.view);
        return (
          <button
            key={tab.label}
            type="button"
            aria-current={active ? "page" : undefined}
            onClick={() => navigate(tab.view)}
            className={cn(
              "flex items-center",
              narrow ? "h-9 flex-auto justify-center gap-[5px] rounded-[18px] text-[13.5px]" : "h-[34px] gap-1.5 rounded-[17px] px-4 text-sm",
              active ? "bg-surface font-extrabold shadow-[0_1px_3px_rgba(17,19,24,0.12)]" : "font-semibold hover:bg-hover",
            )}
          >
            {tab.label}
            {tab.count ? (
              <span
                className={cn(
                  "flex items-center justify-center rounded-full font-extrabold tabular-nums",
                  narrow ? "h-[19px] min-w-[19px] px-[5px] text-[11.5px]" : "h-5 min-w-5 px-1.5 text-xs",
                  tab.news ? "bg-accent-fill text-white" : "bg-window-control text-fg-2",
                )}
              >
                {tab.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </nav>
  );
  const fieldOpen = !narrow || searchOpen || searching;
  const field = (
    <label
      className={cn(
        "flex h-[38px] min-w-[38px] items-center gap-2 overflow-hidden rounded-full bg-window-control px-3 text-fg-2 focus-within:ring-[3px] focus-within:ring-ring/40",
        narrow ? "flex-1" : "w-[230px] shrink",
      )}
    >
      <Search className="size-[15px] shrink-0" strokeWidth={2.4} />
      <input
        type="search"
        autoFocus={narrow && searchOpen}
        value={search}
        onChange={(event) => {
          setSearch(event.target.value);
          setVisibleCount(LIST_PAGE_SIZE);
          // Emptied by hand, the field stays: only its cross or a tab closes it.
          setSearchOpen(narrow);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && (search || narrow)) {
            event.stopPropagation();
            clearSearch();
          }
        }}
        placeholder={apps.length > 0 ? `Search ${apps.length} apps` : "Search apps"}
        aria-label="Search apps"
        className={cn(
          "min-w-0 flex-1 bg-transparent font-semibold text-fg outline-none placeholder:text-fg-3 [&::-webkit-search-cancel-button]:hidden",
          // Under 16px, iOS zooms the page into the field.
          narrow ? "text-base" : "text-sm",
        )}
      />
      {search || narrow ? (
        <button type="button" aria-label={narrow ? "Close the search" : "Clear the search"} onClick={clearSearch} className="text-fg-3 hover:text-fg">
          <X className="size-4" />
        </button>
      ) : null}
    </label>
  );
  const onCustom = !searching && view.kind === "custom";
  const customButton = (
    <button
      type="button"
      aria-label={narrow ? "Custom app" : undefined}
      aria-current={onCustom ? "page" : undefined}
      onClick={() => navigate({ kind: "custom" })}
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full text-sm font-bold transition-colors",
        narrow ? "size-[34px]" : "h-[38px] gap-1.5 px-3.5",
        onCustom ? "bg-accent-soft text-accent-ink" : "bg-window-control hover:bg-pressed",
      )}
    >
      <Plus className={narrow ? "size-[15px]" : "size-3.5"} strokeWidth={narrow ? 2.4 : 2.6} />
      {narrow ? null : "Custom app"}
    </button>
  );
  // Gone, not just invisible, on an app's page: too wide for a phone, it let the whole window slide sideways.
  const toolbar = selectedAppId ? null : narrow ? (
    // Open, the search takes the place of the window's title (see Window).
    <div data-covers-title={fieldOpen || undefined} className="flex w-full min-w-0 items-center justify-end gap-2">
      {fieldOpen ? (
        field
      ) : (
        <>
          <button
            ref={searchButtonRef}
            type="button"
            aria-label="Search apps"
            onClick={() => setSearchOpen(true)}
            className="flex size-[34px] shrink-0 items-center justify-center rounded-full bg-window-control transition-colors hover:bg-pressed"
          >
            <Search className="size-[15px]" strokeWidth={2.4} />
          </button>
          {customButton}
          <span className="mx-0.5 h-[22px] w-px bg-line" />
        </>
      )}
    </div>
  ) : (
    <div className="@container/storebar w-full min-w-0">
      <div className="flex w-full min-w-0 items-center gap-2">
        <span className="hidden flex-1 @4xl/storebar:block" />
        {sections}
        <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
          {field}
          {customButton}
          <span className="mx-0.5 h-[22px] w-px bg-line" />
        </div>
      </div>
    </div>
  );

  return (
    <div ref={measureRef} className="@container/storewin flex h-full flex-col px-3.5 pb-3.5 font-sans text-fg">
      {slots.center ? createPortal(toolbar, slots.center) : <div className="flex shrink-0 pb-3">{toolbar}</div>}
      {narrow && !selectedAppId ? sections : null}
      <main className="@container/store relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-[24px] bg-bg">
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
