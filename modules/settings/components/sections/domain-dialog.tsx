"use client";

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { DomainsState, DomainTarget } from "@/lib/shared/contracts/network";
import { Field, FIELD, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON, errorText } from "@/modules/settings/components/settings-parts";
import { apiJson } from "@/modules/settings/components/sections/settings-api";
import { cn } from "@/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

export const DOMAINS_KEY = ["network", "domains"] as const;
const URL = "/api/v1/network/domains";

/** Polls while a domain is on its way. */
export function useDomains() {
  return useQuery({
    queryKey: DOMAINS_KEY,
    queryFn: () => apiJson<DomainsState>(URL),
    refetchInterval: (query) => (query.state.data?.domains.some((d) => d.status === "working") ? 2000 : false),
  });
}

export function useRemoveDomain() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (domain: string) => apiJson<DomainsState>(`${URL}?domain=${encodeURIComponent(domain)}`, { method: "DELETE" }),
    onSuccess: (data) => queryClient.setQueryData(DOMAINS_KEY, data),
  });
}

const LAN_STEPS = ["Looking for the domain on Cloudflare", "Adding the DNS record", "Getting the certificate from Let's Encrypt"];

/** Board CSet21_domain. */
export function DomainDialog({ state, address, onOpenChange }: { state: DomainsState; address: string | null; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const live = useDomains().data ?? state;
  const [domain, setDomain] = useState("");
  const [target, setTarget] = useState<DomainTarget>(state.lanAvailable ? "internet" : "lan");
  const [started, setStarted] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: () => apiJson<DomainsState>(URL, { method: "POST", body: { domain, target } }),
    onSuccess: (data) => (queryClient.setQueryData(DOMAINS_KEY, data), setStarted(domain.trim().toLowerCase())),
  });
  const entry = started ? live.domains.find((d) => d.domain === started) : null;
  const stepIndex = entry ? LAN_STEPS.indexOf(entry.step) : -1;
  const options: { key: DomainTarget; title: string; sub: string; off: string | null }[] = [
    { key: "lan", title: "This network", sub: `${address ?? "This server"} · fast at home, Tailscale away`, off: state.lanAvailable },
    { key: "internet", title: "The internet", sub: "Through the Cloudflare Tunnel, open to everyone", off: state.internetAvailable },
  ];

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-[620px]">
        <DialogHeader>
          <DialogTitle>Add a domain</DialogTitle>
          <DialogDescription>Open homeio by name, with HTTPS, at home and away.</DialogDescription>
        </DialogHeader>
        {!state.cloudflare ? <Notice>Homeio sets the domain up through Cloudflare. Add a Cloudflare API token in Integrations › Cloudflare Tunnel first.</Notice> : null}
        <Field label="Domain">
          <input className={`${FIELD} font-mono`} value={domain} disabled={Boolean(started)} placeholder="homeio.example.com" onChange={(event) => setDomain(event.target.value)} />
        </Field>
        <fieldset className="flex flex-col gap-2" disabled={Boolean(started)}>
          <legend className="mb-2 text-[14px] font-extrabold">Where it points</legend>
          <div className="flex flex-wrap gap-2">
            {options.map((option) => (
              <label key={option.key} className={cn("flex min-w-[220px] flex-1 flex-col gap-1 rounded-[18px] border-2 p-3.5", target === option.key ? "border-accent-fill bg-accent-soft" : "border-line", option.off && "opacity-55")}>
                <span className="flex items-center gap-2 text-[16px] font-extrabold">
                  <input type="radio" name="domain-target" className="size-[18px] accent-[#1A66E0]" disabled={Boolean(option.off)} checked={target === option.key} onChange={() => setTarget(option.key)} />
                  {option.title}
                  {option.key === "lan" && !option.off ? <span className="rounded-full bg-ok-soft px-2.5 py-1 text-[12px] font-extrabold text-ok-ink">Recommended</span> : null}
                </span>
                <span className="text-[13px] font-semibold text-fg-2">{option.off ?? option.sub}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {target === "lan" ? (
          <ol className="m-0 flex list-none flex-col overflow-hidden rounded-[18px] border border-line p-0">
            {[
              ["The domain is on Cloudflare", "Found with the token already saved for the tunnel"],
              ["Homeio adds the DNS record", `${domain.split(".")[0] || "homeio"} → ${address ?? "this server"}`],
              ["Let's Encrypt issues the certificate", "Checked through DNS, renewed every 60 days"],
            ].map(([title, sub], index) => {
              const done = entry?.status === "ok" || (entry?.status === "working" && stepIndex > index);
              const now = entry?.status === "working" && stepIndex === index;
              return (
                <li key={title} className="flex min-h-[60px] items-center gap-3 border-t border-line px-4 first:border-t-0">
                  <span className={cn("flex size-5 shrink-0 items-center justify-center rounded-md border-2", done ? "border-0 bg-accent-fill text-white" : now ? "animate-pulse border-accent-fill" : "border-fg-2")} aria-hidden="true">
                    {done ? "✓" : null}
                  </span>
                  <span className="flex flex-col">
                    <span className="text-[15px] font-extrabold">{title}</span>
                    <span className="text-[13px] font-semibold text-fg-2">{sub}</span>
                  </span>
                </li>
              );
            })}
          </ol>
        ) : null}
        {entry?.status === "ok" ? <Notice tone="info">{`Done. Open https://${entry.domain}`}</Notice> : null}
        {entry?.status === "failed" ? <Notice tone="bad">{entry.error}</Notice> : null}
        {add.error ? <Notice tone="bad">{errorText(add.error)}</Notice> : null}
        <DialogFooter className="items-center">
          <span className="mr-auto text-[13px] font-semibold text-fg-2">{entry?.status === "working" ? entry.step + "…" : "About a minute."}</span>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
            {started ? "Close" : "Cancel"}
          </button>
          {started ? null : (
            <button type="button" className={PRIMARY_BUTTON} disabled={!state.cloudflare || !domain.trim() || add.isPending} onClick={() => add.mutate()}>
              {add.isPending ? "Starting…" : "Add domain"}
            </button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
