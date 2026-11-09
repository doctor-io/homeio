"use client";

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Switch } from "@/components/ui/switch";
import type { OffsiteBackup } from "@/lib/shared/contracts/system";
import { useNetworkShares } from "@/modules/files/hooks/useNetworkShares";
import { Field, FIELD, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON, errorText } from "@/modules/settings/components/settings-parts";
import { apiJson } from "@/modules/settings/components/sections/settings-api";
import { cn } from "@/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

export const OFFSITE_KEY = ["system", "backups", "offsite"] as const;
const URL = "/api/v1/system/backups/offsite";

export function useOffsite() {
  return useQuery({ queryKey: OFFSITE_KEY, queryFn: () => apiJson<OffsiteBackup>(URL) });
}

export function useCopyNow() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiJson<{ copiedTo: string }>(`${URL}/run`, { method: "POST" }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: OFFSITE_KEY }),
  });
}

/** Board CSet21_offsite. Google Drive is drawn but Homeio only reads Drive today, so it shows why it cannot be picked. */
export function OffsiteDialog({ saved, onOpenChange }: { saved: OffsiteBackup; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const shares = useNetworkShares();
  const [shareId, setShareId] = useState(saved.shareId);
  const [folder, setFolder] = useState(saved.folder);
  const [encrypt, setEncrypt] = useState(saved.encrypt);
  const [password, setPassword] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (enabled: boolean) => apiJson<OffsiteBackup>(URL, { method: "PUT", body: { enabled, shareId, folder, encrypt, ...(password === null ? {} : { password }) } }),
    onSuccess: (data) => (queryClient.setQueryData(OFFSITE_KEY, data), onOpenChange(false)),
  });

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-[620px]">
        <DialogHeader>
          <DialogTitle>Copy backups elsewhere</DialogTitle>
          <DialogDescription>If this server’s disk dies, the copy on another machine still has everything.</DialogDescription>
        </DialogHeader>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-[14px] font-extrabold">Copy to</legend>
          <div className="flex flex-col overflow-hidden rounded-[18px] border border-line">
            {(shares.data ?? []).map((share) => (
              <label key={share.id} className={cn("flex min-h-[60px] items-center gap-3 border-t border-line px-4 first:border-t-0", shareId === share.id && "bg-accent-soft")}>
                <input type="radio" name="offsite-share" className="size-[18px] accent-[#1A66E0]" checked={shareId === share.id} onChange={() => setShareId(share.id)} />
                <HomeioIcon name="nas" size={32} />
                <span className="flex flex-col">
                  <span className="text-[15px] font-extrabold">{share.share}</span>
                  <span className="text-[13px] font-semibold text-fg-2">
                    {share.host} · {share.isMounted ? "connected" : "not connected now"}
                  </span>
                </span>
              </label>
            ))}
            <label className="flex min-h-[60px] items-center gap-3 border-t border-line px-4 opacity-60 first:border-t-0">
              <input type="radio" name="offsite-share" disabled className="size-[18px]" />
              <HomeioIcon name="google-drive" size={32} />
              <span className="flex flex-col">
                <span className="text-[15px] font-extrabold">Google Drive</span>
                <span className="text-[13px] font-semibold text-fg-2">Homeio can only read your Drive for now</span>
              </span>
            </label>
          </div>
          {shares.data && shares.data.length === 0 ? <span className="text-[13px] font-semibold text-fg-2">Add a network share in Files › Network first.</span> : null}
        </fieldset>
        <Field label="Folder there">
          <input className={`${FIELD} font-mono`} value={folder} onChange={(event) => setFolder(event.target.value)} />
        </Field>
        <label className="flex items-center justify-between gap-3">
          <span className="flex flex-col">
            <span className="text-[15px] font-extrabold">Encrypt the copy</span>
            <span className="text-[13px] font-semibold text-fg-2">Whoever opens the share sees only scrambled files</span>
          </span>
          <Switch checked={encrypt} onCheckedChange={setEncrypt} aria-label="Encrypt the copy" />
        </label>
        {encrypt ? (
          <Field label="Password for the copy" hint="Keep it somewhere else: without it, the copy cannot be restored.">
            <input className={FIELD} type="password" autoComplete="new-password" value={password ?? ""} placeholder={saved.hasPassword ? "•••••••• saved" : ""} onChange={(event) => setPassword(event.target.value)} />
          </Field>
        ) : null}
        {save.error ? <Notice tone="bad">{errorText(save.error)}</Notice> : null}
        <DialogFooter className="items-center">
          <span className="mr-auto text-[13px] font-semibold text-fg-2">After each nightly backup · keeps the last {saved.keep}.</span>
          {saved.enabled ? (
            <button type="button" className={SECONDARY_BUTTON} disabled={save.isPending} onClick={() => save.mutate(false)}>
              Turn off
            </button>
          ) : (
            <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
              Cancel
            </button>
          )}
          <button type="button" className={PRIMARY_BUTTON} disabled={save.isPending || !shareId} onClick={() => save.mutate(true)}>
            {save.isPending ? "Saving…" : "Save"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
