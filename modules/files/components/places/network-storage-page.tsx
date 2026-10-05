"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Loader2, PanelLeftIcon, RotateCw } from "@/components/icons/platform-icons";
import type { NetworkShareStatus } from "@/lib/shared/contracts/files";
import { cn } from "@/lib/utils";
import {
  useCreateNetworkShare,
  useDiscoverNetworkServers,
  useDiscoverNetworkShares,
  useMountNetworkShare,
  useNetworkShares,
  useRemoveNetworkShare,
  useUnmountNetworkShare,
} from "@/modules/files/hooks/useNetworkShares";
import { useEffect, useRef, useState, type ReactNode } from "react";

// "Network storage — add a NAS share" from the canvas: the shares this server
// uses like local folders, the machines found on the network, and the form
// to add one.

type Draft = { host: string; share: string; username: string; password: string };
const EMPTY: Draft = { host: "", share: "", username: "", password: "" };

const pill =
  "h-11 shrink-0 rounded-full px-5 text-[15px] font-bold whitespace-nowrap transition-colors disabled:opacity-50";

function StatusChip({ connected }: { connected: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-extrabold",
        connected ? "bg-ok-soft text-ok-ink" : "bg-surface-2 text-fg-2",
      )}
    >
      <span className={cn("size-[7px] rounded-full", connected ? "animate-homeio-pulse bg-[#22C55E]" : "bg-fg-3")} />
      {connected ? "Connected" : "Not connected"}
    </span>
  );
}

function ShareCard({
  share,
  onOpen,
}: {
  share: NetworkShareStatus;
  onOpen: (share: NetworkShareStatus) => void;
}) {
  const mount = useMountNetworkShare();
  const unmount = useUnmountNetworkShare();
  const remove = useRemoveNetworkShare();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const busy = mount.isPending || unmount.isPending || remove.isPending;
  const error = [mount.error, unmount.error, remove.error].find(Boolean) as Error | undefined;

  return (
    <div className="flex flex-col gap-3 rounded-[22px] bg-surface px-[18px] py-4 shadow-[var(--shadow-hairline)]">
      <div className="flex items-center gap-3.5">
        <button
          type="button"
          onClick={() => onOpen(share)}
          disabled={!share.isMounted}
          className="flex min-w-0 flex-1 items-center gap-3.5 text-left disabled:cursor-default"
        >
          <HomeioIcon name="nas" size={56} lift />
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-base font-extrabold">{share.share}</span>
            <span className="truncate text-[13px] font-semibold text-fg-2">
              {`//${share.host}/${share.share} · signed in as ${share.username}`}
            </span>
          </span>
        </button>
        <StatusChip connected={share.isMounted} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {share.isMounted ? (
          <button type="button" onClick={() => onOpen(share)} className={cn(pill, "h-9 bg-accent-fill px-4 text-sm font-extrabold text-white hover:brightness-110")}>
            Open
          </button>
        ) : null}
        <button
          type="button"
          disabled={busy}
          onClick={() => (share.isMounted ? unmount.mutate(share.id) : mount.mutate(share.id))}
          className={cn(pill, "h-9 bg-surface-2 px-4 text-sm hover:bg-surface-3")}
        >
          {mount.isPending || unmount.isPending ? <Loader2 className="inline size-4 animate-spin" /> : share.isMounted ? "Disconnect" : "Connect"}
        </button>
        <span className="flex-1" />
        {confirmRemove ? (
          <>
            <span className="text-[13px] font-semibold text-fg-2">Files on the NAS stay there.</span>
            <button type="button" onClick={() => setConfirmRemove(false)} className={cn(pill, "h-9 px-4 text-sm hover:bg-hover")}>
              Keep
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => remove.mutate(share.id)}
              className={cn(pill, "h-9 bg-danger-fill px-4 text-sm font-extrabold text-white hover:brightness-110")}
            >
              Remove
            </button>
          </>
        ) : (
          <button type="button" onClick={() => setConfirmRemove(true)} className={cn(pill, "h-9 px-4 text-sm text-danger-ink hover:bg-danger-soft")}>
            Remove…
          </button>
        )}
      </div>
      {error ? <p className="text-[13px] font-semibold text-danger-ink">{error.message}</p> : null}
    </div>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return <label className="flex flex-col gap-[5px] text-[13px] font-bold">{label}{children}</label>;
}

const fieldClass =
  "h-11 w-full rounded-[14px] border border-line bg-surface px-3.5 text-[15px] font-medium text-fg outline-none transition-colors placeholder:text-fg-3 focus:border-2 focus:border-accent-fill focus:px-[13px]";

function AddShareDialog({
  initialHost,
  onClose,
  onAdded,
}: {
  initialHost: string;
  onClose: () => void;
  onAdded: (share: NetworkShareStatus) => void;
}) {
  const [draft, setDraft] = useState<Draft>({ ...EMPTY, host: initialHost });
  const [shares, setShares] = useState<string[]>([]);
  const [localError, setLocalError] = useState<string | null>(null);
  const create = useCreateNetworkShare();
  const discoverShares = useDiscoverNetworkShares();
  const set = (key: keyof Draft) => (event: { target: { value: string } }) =>
    setDraft((current) => ({ ...current, [key]: event.target.value }));
  const error = localError ?? (create.error instanceof Error ? create.error.message : null);

  async function findShares() {
    if (!draft.host.trim() || !draft.username.trim() || !draft.password) return;
    try {
      const result = await discoverShares.mutateAsync({
        host: draft.host.trim(),
        username: draft.username.trim(),
        password: draft.password,
      });
      setShares(result.shares);
    } catch {
      // Listing shares is a convenience; typing the name still works.
    }
  }

  async function submit() {
    setLocalError(null);
    if (!draft.host.trim() || !draft.share.trim() || !draft.username.trim() || !draft.password) {
      setLocalError("Fill in the server, the share, the username and the password.");
      return;
    }
    try {
      const share = await create.mutateAsync({
        host: draft.host.trim(),
        share: draft.share.trim(),
        username: draft.username.trim(),
        password: draft.password,
      });
      onAdded(share);
    } catch {
      // Shown from the mutation state.
    }
  }

  return (
    <div className="homeio-anim-overlay absolute inset-0 z-[205] flex items-center justify-center bg-scrim px-4 backdrop-blur-[4px]" data-state="open" onClick={onClose}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label="Add a network share"
        data-state="open"
        className="homeio-anim-dialog flex max-h-full w-full max-w-[460px] flex-col gap-3 overflow-y-auto rounded-[28px] bg-surface p-6 text-fg shadow-[var(--shadow-panel)]"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <h3 className="text-[22px] font-extrabold">Add a network share</h3>
        <p className="mb-1 text-sm font-medium text-fg-2">SMB share from a NAS or another computer.</p>
        <Field label="Server">
          <input autoFocus className={fieldClass} placeholder="nas.local or 192.168.1.100" value={draft.host} onChange={set("host")} />
        </Field>
        <Field label="Share">
          <input className={fieldClass} placeholder="Media" list="homeio-found-shares" value={draft.share} onChange={set("share")} onFocus={() => void findShares()} />
          <datalist id="homeio-found-shares">
            {shares.map((share) => (
              <option key={share} value={share} />
            ))}
          </datalist>
        </Field>
        <Field label="Username">
          <input className={fieldClass} autoComplete="off" placeholder="Name on the NAS" value={draft.username} onChange={set("username")} />
        </Field>
        <Field label="Password">
          <input className={fieldClass} type="password" autoComplete="new-password" placeholder="Password on the NAS" value={draft.password} onChange={set("password")} onBlur={() => void findShares()} />
        </Field>
        {error ? <p className="text-[13px] font-semibold text-danger-ink">{error}</p> : null}
        <div className="mt-1 flex justify-end gap-2.5">
          <button type="button" onClick={onClose} className={cn(pill, "bg-surface-2 hover:bg-surface-3")}>
            Cancel
          </button>
          <button type="submit" disabled={create.isPending} className={cn(pill, "bg-accent-fill font-extrabold text-white hover:brightness-110")}>
            {create.isPending ? "Connecting…" : "Connect"}
          </button>
        </div>
      </form>
    </div>
  );
}

export function NetworkStoragePage({
  openAddForm,
  onOpenSidebar,
  onOpenShare,
}: {
  /** The sidebar's "Add a share" opens the page with the form up (remounted per request). */
  openAddForm: boolean;
  onOpenSidebar: () => void;
  onOpenShare: (share: NetworkShareStatus) => void;
}) {
  const sharesQuery = useNetworkShares();
  const discover = useDiscoverNetworkServers();
  const [found, setFound] = useState<string[] | null>(null);
  const [adding, setAdding] = useState<string | null>(openAddForm ? "" : null);
  const ran = useRef(false);
  const shares = sharesQuery.data ?? [];
  const knownHosts = new Set(shares.map((share) => share.host.toLowerCase()));
  const others = (found ?? []).filter((host) => !knownHosts.has(host.toLowerCase()));

  function look() {
    discover.mutate(undefined, { onSuccess: (result) => setFound(result.servers) });
  }

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    look();
    // Once per visit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-[22px]">
      <div className="flex items-end gap-2.5">
        <button
          type="button"
          onClick={onOpenSidebar}
          aria-label="Show places"
          className="flex size-11 shrink-0 items-center justify-center self-center rounded-full bg-surface shadow-[var(--shadow-hairline)] @2xl/files:hidden"
        >
          <PanelLeftIcon className="size-[18px]" />
        </button>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-[13px] font-semibold text-fg-2">Shares on other machines, used like local folders</span>
          <h1 className="text-[32px] leading-tight font-extrabold tracking-[-0.02em]">Network storage</h1>
        </div>
        <button type="button" onClick={() => setAdding("")} className={cn(pill, "bg-accent-fill font-extrabold text-white hover:brightness-110")}>
          Add a share
        </button>
      </div>

      {sharesQuery.isLoading ? (
        <Loader2 className="size-5 animate-spin self-center text-fg-3" />
      ) : shares.length === 0 ? (
        <div className="flex items-center gap-3.5 rounded-[22px] bg-surface px-[18px] py-4 shadow-[var(--shadow-hairline)]">
          <HomeioIcon name="add-share" size={56} />
          <span className="flex flex-col">
            <span className="text-base font-extrabold">No shares yet</span>
            <span className="text-[13px] font-semibold text-fg-2">Add one from a NAS or a computer, then open it like any folder.</span>
          </span>
        </div>
      ) : (
        shares.map((share) => <ShareCard key={share.id} share={share} onOpen={onOpenShare} />)
      )}

      <div className="flex items-center justify-between">
        <span className="text-[15px] font-extrabold">Found on your network</span>
        <button
          type="button"
          onClick={look}
          disabled={discover.isPending}
          className="flex h-9 items-center gap-1.5 rounded-full px-3 text-[13px] font-bold text-fg-2 transition-colors hover:bg-hover hover:text-fg disabled:opacity-60"
        >
          {discover.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCw className="size-3.5" />}
          Look again
        </button>
      </div>
      {discover.isError ? (
        <p className="text-sm font-semibold text-fg-2">Looking for machines didn’t work. You can still add a share by its address.</p>
      ) : found !== null && others.length === 0 ? (
        <p className="text-sm font-semibold text-fg-2">No other machines with shares answered.</p>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2.5">
          {others.map((host) => (
            <button
              key={host}
              type="button"
              onClick={() => setAdding(host)}
              className="flex flex-col items-start gap-2 rounded-[20px] bg-surface p-4 text-left shadow-[var(--shadow-hairline)] transition-colors hover:bg-surface-2"
            >
              <HomeioIcon name="nas" size={52} lift />
              <span className="w-full truncate text-[15px] font-extrabold">{host}</span>
              <span className="-mt-1.5 text-[13px] font-semibold text-fg-2">Shares files (SMB)</span>
            </button>
          ))}
        </div>
      )}

      {adding !== null ? (
        <AddShareDialog
          initialHost={adding}
          onClose={() => setAdding(null)}
          onAdded={() => setAdding(null)}
        />
      ) : null}
    </div>
  );
}
