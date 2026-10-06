"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { AlertTriangle, Loader2, MoreHorizontal } from "@/components/icons/platform-icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import type { StoreAppSummary, StoreCatalogSource } from "@/lib/shared/contracts/apps";
import { cn } from "@/lib/utils";
import { StorePageHeader } from "@/modules/apps/components/store/store-discover";
import { formatSynced, sourceTag } from "@/modules/apps/components/store/store-model";
import { useStoreSourceActions } from "@/modules/apps/hooks/useStoreSources";
import { useMemo, useState } from "react";

const PILL = "flex h-11 shrink-0 items-center justify-center gap-2 rounded-full px-5 text-[15px] font-bold whitespace-nowrap transition-colors disabled:opacity-60";

function SourceCard({
  source,
  appCount,
  pending,
  onToggle,
  onRefresh,
  onRemove,
}: {
  source: StoreCatalogSource;
  appCount: number;
  pending: boolean;
  onToggle: (enabled: boolean) => void;
  onRefresh: () => void;
  onRemove: () => void;
}) {
  const official = source.kind === "official";
  return (
    <article className="flex items-center gap-4 rounded-[22px] bg-surface px-[18px] py-4 shadow-[var(--shadow-hairline)]">
      <HomeioIcon name={official ? "app-store" : "apps"} size={44} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-base font-extrabold">{source.name}</span>
          <span
            className={cn(
              "flex h-[22px] shrink-0 items-center rounded-full px-2 text-[11.5px] font-extrabold",
              official ? "bg-accent-soft text-accent-ink" : "bg-warn-soft text-warn-ink",
            )}
          >
            {sourceTag(source)}
          </span>
        </span>
        <span className="truncate font-mono text-[12.5px] text-fg-2">{source.url}</span>
        {source.status === "error" && source.lastError ? (
          <span className="truncate text-[12.5px] font-semibold text-danger-ink">{source.lastError}</span>
        ) : null}
      </span>
      <span className="hidden shrink-0 flex-col items-end gap-0.5 @xl/store:flex">
        <span className="text-sm font-extrabold tabular-nums">
          {source.enabled ? `${appCount} ${appCount === 1 ? "app" : "apps"}` : "—"}
        </span>
        <span className="text-[12.5px] font-semibold text-fg-2">{formatSynced(source)}</span>
      </span>
      {pending ? <Loader2 className="size-4 shrink-0 animate-spin text-fg-3" /> : null}
      <Switch
        checked={source.enabled}
        disabled={pending}
        onCheckedChange={onToggle}
        aria-label={`Use ${source.name}`}
      />
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`More for ${source.name}`}
          className="flex size-[34px] shrink-0 items-center justify-center rounded-full text-fg-2 hover:bg-hover hover:text-fg"
        >
          <MoreHorizontal className="size-[18px]" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem disabled={!source.enabled || pending} onSelect={onRefresh}>
            Sync now
          </DropdownMenuItem>
          {!official ? (
            <DropdownMenuItem variant="destructive" disabled={pending} onSelect={onRemove}>
              Remove
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </article>
  );
}

function AddSourceDialog({ onClose }: { onClose: () => void }) {
  const { addSource } = useStoreSourceActions();
  const [address, setAddress] = useState("");
  const error = addSource.error instanceof Error ? addSource.error.message : null;

  return (
    <div
      className="homeio-anim-overlay absolute inset-0 z-[205] flex items-center justify-center rounded-[24px] bg-scrim px-4 backdrop-blur-[4px]"
      data-state="open"
      onClick={onClose}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label="Add a source"
        data-state="open"
        className="homeio-anim-dialog flex max-h-full w-full max-w-[520px] flex-col gap-3.5 overflow-y-auto rounded-[28px] bg-surface p-6 text-fg shadow-[var(--shadow-panel)]"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (!address.trim()) return;
          addSource.mutate({ url: address.trim() }, { onSuccess: onClose });
        }}
      >
        <h3 className="text-[22px] font-extrabold">Add an app source</h3>
        <p className="text-sm font-medium text-fg-2">
          Paste the address of a store. CasaOS community stores work as they are, including their icons and screenshots.
        </p>
        <label className="flex flex-col gap-1.5 text-[13px] font-bold">
          Address
          <input
            autoFocus
            type="url"
            required
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            placeholder="https://github.com/…/archive/refs/heads/main.zip"
            className="h-11 rounded-[14px] border border-line-strong bg-surface px-3.5 font-mono text-[13px] font-medium text-fg outline-none focus:border-accent-fill focus:ring-[3px] focus:ring-ring/30"
          />
        </label>
        <div className="flex items-start gap-2.5 rounded-[16px] bg-warn-soft px-3.5 py-3 text-[13px] font-semibold text-warn-ink">
          <AlertTriangle className="mt-px size-[18px] shrink-0" />
          Community sources are not reviewed by Homeio. Apps from them are marked so you can tell.
        </div>
        {error ? <p className="text-[13px] font-semibold text-danger-ink">{error}</p> : null}
        <div className="flex justify-end gap-2.5 pt-1">
          <button type="button" onClick={onClose} className={cn(PILL, "bg-surface-2 hover:bg-surface-3")}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={addSource.isPending || !address.trim()}
            className={cn(PILL, "bg-accent-fill font-extrabold text-white hover:brightness-110")}
          >
            {addSource.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
            {addSource.isPending ? "Reading the store…" : "Add source"}
          </button>
        </div>
      </form>
    </div>
  );
}

/** "App sources" from the canvas: every store Homeio reads, each with a switch. */
export function StoreSourcesPage({
  sources,
  apps,
  isLoading,
  error,
  onOpenSidebar,
}: {
  sources: StoreCatalogSource[];
  apps: StoreAppSummary[];
  isLoading: boolean;
  error: string | null;
  onOpenSidebar: () => void;
}) {
  const { updateSource, refreshSource, removeSource } = useStoreSourceActions();
  const [adding, setAdding] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const countBySource = useMemo(() => {
    const counts = new Map<string, number>();
    for (const app of apps) counts.set(app.sourceId, (counts.get(app.sourceId) ?? 0) + 1);
    return counts;
  }, [apps]);

  const pendingId =
    (updateSource.isPending ? updateSource.variables?.sourceId : undefined) ??
    (refreshSource.isPending ? refreshSource.variables : undefined) ??
    (removeSource.isPending ? removeSource.variables : undefined) ??
    null;

  const report = (failure: unknown) =>
    setActionError(failure instanceof Error ? failure.message : "That didn’t work. Try again.");

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-[22px]">
        <StorePageHeader
          title="App sources"
          subtitle="Homeio reads app stores in its own format and in CasaOS format"
          onOpenSidebar={onOpenSidebar}
        >
          <button
            type="button"
            onClick={() => setAdding(true)}
            className={cn(PILL, "bg-accent-fill font-extrabold text-white hover:brightness-110")}
          >
            Add a source
          </button>
        </StorePageHeader>

        {error || actionError ? (
          <p role="alert" className="rounded-[16px] bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink">
            {actionError ?? error}
          </p>
        ) : null}

        {isLoading && sources.length === 0 ? (
          <Loader2 className="size-6 animate-spin self-center text-fg-3" />
        ) : (
          <div className="flex flex-col gap-2.5">
            {sources.map((source) => (
              <SourceCard
                key={source.id}
                source={source}
                appCount={countBySource.get(source.id) ?? 0}
                pending={pendingId === source.id}
                onToggle={(enabled) => {
                  setActionError(null);
                  updateSource.mutate({ sourceId: source.id, payload: { enabled } }, { onError: report });
                }}
                onRefresh={() => {
                  setActionError(null);
                  refreshSource.mutate(source.id, { onError: report });
                }}
                onRemove={() => {
                  setActionError(null);
                  removeSource.mutate(source.id, { onError: report });
                }}
              />
            ))}
          </div>
        )}
      </div>
      {adding ? <AddSourceDialog onClose={() => setAdding(false)} /> : null}
    </>
  );
}
