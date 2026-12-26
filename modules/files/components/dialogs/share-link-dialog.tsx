"use client";

import { copyText } from "@/lib/client/copy-text";
import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { FileShareLink, SaveFileShareLinkRequest } from "@/lib/shared/contracts/files";
import { cn } from "@/lib/utils";
import type { FileEntry } from "@/modules/files/components/file-manager-presenters";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

// "Share a link" from the Files boards: a public link to one file, with how
// long it works, an optional password, and whether it can be downloaded.
// Opening the dialog makes the link; "Stop sharing" ends it at once.

const IMAGE = /^(png|jpe?g|gif|webp|bmp)$/i;

const EXPIRY: { days: number | null; label: string }[] = [
  { days: 1, label: "In 1 day" },
  { days: 7, label: "In 7 days" },
  { days: 30, label: "In 30 days" },
  { days: null, label: "Never" },
];

const CHIP = "rounded-xl bg-surface-2 px-3 py-2 text-sm font-extrabold hover:bg-surface-3 disabled:opacity-50";

async function request(method: "GET" | "POST" | "DELETE", body?: unknown, path?: string) {
  const query = path ? `?path=${encodeURIComponent(path)}` : "";
  const res = await fetch(`/api/v1/files/share-links${query}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as { link?: FileShareLink | null; error?: string };
  if (!res.ok) throw new Error(json.error ?? "The link couldn’t be changed");
  return json.link ?? null;
}

/** Days left on a link, rounded to the choice it was made with. */
function expiryDays(link: FileShareLink) {
  if (!link.expiresAt) return null;
  const days = (new Date(link.expiresAt).getTime() - new Date(link.createdAt).getTime()) / 86_400_000;
  return EXPIRY.reduce((best, option) =>
    option.days !== null && Math.abs(option.days - days) < Math.abs((best.days ?? Infinity) - days) ? option : best,
  ).days;
}

function Row({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 border-t border-line pt-2">
      <span className="flex flex-col">
        <span className="text-[15px] font-bold">{label}</span>
        <span className="text-[13px] font-medium text-fg-2">{hint}</span>
      </span>
      {children}
    </div>
  );
}

export function ShareLinkDialog({ entry, onClose }: { entry: FileEntry | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const key = ["files", "share-link", entry?.path ?? ""];
  const [copied, setCopied] = useState(false);
  const [password, setPassword] = useState<string | null>(null);

  const link = useQuery({
    queryKey: key,
    enabled: entry !== null,
    staleTime: Infinity,
    retry: false,
    // Sharing is what the dialog is for: a file without a link gets one.
    queryFn: async () =>
      (await request("GET", undefined, entry!.path)) ??
      (await request("POST", { path: entry!.path, expiresInDays: 7, allowDownload: true } satisfies SaveFileShareLinkRequest)),
  });

  const save = useMutation({
    mutationFn: (change: Partial<SaveFileShareLinkRequest>) => {
      const current = link.data!;
      return request("POST", {
        path: current.path,
        allowDownload: current.allowDownload,
        ...change,
      } satisfies SaveFileShareLinkRequest);
    },
    onSuccess: (next) => queryClient.setQueryData(key, next),
  });

  const stop = useMutation({
    mutationFn: () => request("DELETE", undefined, entry!.path),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: key });
      onClose();
    },
  });

  const url = link.data && typeof window !== "undefined" ? `${window.location.origin}/s/${link.data.token}` : "";
  const error = (link.error ?? save.error ?? stop.error)?.message;
  const busy = save.isPending || stop.isPending || !link.data;

  return (
    <Dialog
      open={entry !== null}
      onOpenChange={(open) => {
        if (open) return;
        setPassword(null);
        setCopied(false);
        onClose();
      }}
    >
      <DialogContent showCloseButton={false} className="gap-3.5 p-6 font-sans sm:max-w-[480px]">
        <div className="flex items-center gap-3.5">
          {entry && entry.ext && IMAGE.test(entry.ext) ? (
            // eslint-disable-next-line @next/next/no-img-element -- a file on this server
            <img src={`/api/v1/files/asset?path=${encodeURIComponent(entry.path)}`} alt="" className="size-14 rounded-[14px] object-cover" />
          ) : (
            <HomeioIcon name="files" size={56} />
          )}
          <span className="flex min-w-0 flex-col">
            <DialogTitle className="truncate text-xl font-extrabold">Share “{entry?.name}”</DialogTitle>
            <DialogDescription className="text-[13px] font-semibold text-fg-2">
              People without a Homeio account can open the link
            </DialogDescription>
          </span>
        </div>

        <div className="flex items-center gap-2 rounded-2xl bg-bg py-1.5 pr-1.5 pl-4">
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{url || "Making the link…"}</span>
          <button
            type="button"
            disabled={!url}
            onClick={() => {
              void copyText(url).then(setCopied);
            }}
            className="h-[38px] rounded-full bg-accent-fill px-4 text-sm font-extrabold text-white hover:brightness-110 disabled:opacity-50"
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>

        <Row label="Expires" hint="The link stops working after this">
          <select
            aria-label="Expires"
            disabled={busy}
            value={String(link.data ? expiryDays(link.data) : 7)}
            onChange={(event) => save.mutate({ expiresInDays: event.target.value === "null" ? null : Number(event.target.value) })}
            className={cn(CHIP, "appearance-none text-center")}
          >
            {EXPIRY.map((option) => (
              <option key={option.label} value={String(option.days)}>
                {option.label}
              </option>
            ))}
          </select>
        </Row>

        <Row label="Password" hint="Asked before the file opens">
          <button
            type="button"
            disabled={busy}
            aria-pressed={Boolean(link.data?.hasPassword)}
            onClick={() => (link.data?.hasPassword ? save.mutate({ password: null }) : setPassword((current) => (current === null ? "" : null)))}
            className={CHIP}
          >
            {link.data?.hasPassword ? "On" : "Off"}
          </button>
        </Row>
        {password !== null && !link.data?.hasPassword ? (
          <form
            className="-mt-1 flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (password) save.mutate({ password }, { onSuccess: () => setPassword(null) });
            }}
          >
            <input
              type="password"
              autoFocus
              aria-label="New password for the link"
              placeholder="Password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="h-10 min-w-0 flex-1 rounded-xl border border-line bg-bg px-3 text-sm font-semibold outline-none focus:ring-[3px] focus:ring-ring/40"
            />
            <button type="submit" disabled={!password || busy} className={CHIP}>
              Set
            </button>
          </form>
        ) : null}

        <Row label="Allow download" hint="The original file, full size">
          <button
            type="button"
            disabled={busy}
            aria-pressed={Boolean(link.data?.allowDownload)}
            onClick={() => save.mutate({ allowDownload: !link.data?.allowDownload })}
            className={CHIP}
          >
            {link.data?.allowDownload === false ? "Off" : "On"}
          </button>
        </Row>

        {error ? (
          <p role="alert" className="rounded-2xl bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink">
            {error}
          </p>
        ) : null}

        <div className="mt-1 flex justify-between gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => stop.mutate()}
            className="h-11 rounded-full px-4 text-[15px] font-bold text-danger-ink hover:bg-danger-soft disabled:opacity-50"
          >
            Stop sharing
          </button>
          <button type="button" onClick={onClose} className="h-11 rounded-full bg-surface-2 px-[22px] text-[15px] font-bold hover:bg-surface-3">
            Done
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
