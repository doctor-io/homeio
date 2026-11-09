"use client";

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { NotificationCategory, Webhook, WebhookFormat } from "@/lib/shared/contracts/notifications";
import { Field, FIELD, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON, errorText } from "@/modules/settings/components/settings-parts";
import { apiJson } from "@/modules/settings/components/sections/settings-api";
import { cn } from "@/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

export const WEBHOOKS_KEY = ["settings", "webhooks"] as const;
const URL = "/api/v1/settings/webhooks";

const FORMATS: [WebhookFormat, string][] = [
  ["json", "JSON"],
  ["discord", "Discord"],
  ["slack", "Slack"],
  ["homeassistant", "Home Assistant"],
];
const KINDS: [NotificationCategory, string][] = [
  ["apps", "An app crashes or restarts"],
  ["security", "Failed sign-ins"],
  ["maintenance", "Backups and updates"],
];

export function useWebhooks() {
  return useQuery({ queryKey: WEBHOOKS_KEY, queryFn: () => apiJson<Webhook[]>(URL) });
}

function preview(format: WebhookFormat) {
  if (format === "discord") return "**Jellyfin stopped** · homeio · 14:31\nRestarted it. It is running again.";
  if (format === "slack") return "*Jellyfin stopped* · homeio\nRestarted it. It is running again.";
  return '{ "title": "Jellyfin stopped", "body": "Restarted it.",\n  "kind": "error", "category": "apps", "server": "homeio" }';
}

/** Board CSet21_webhook, with the saved ones listed above the form. */
export function WebhooksDialog({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const hooks = useWebhooks();
  const [url, setUrl] = useState("");
  const [format, setFormat] = useState<WebhookFormat>("discord");
  const [categories, setCategories] = useState<NotificationCategory[]>(["apps", "security"]);
  const [note, setNote] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: WEBHOOKS_KEY });

  const add = useMutation({
    mutationFn: () => apiJson<Webhook>(URL, { method: "POST", body: { url, format, categories } }),
    onSuccess: () => (setUrl(""), setNote(null), refresh()),
    onError: (reason) => setNote({ tone: "bad", text: errorText(reason) }),
  });
  const remove = useMutation({ mutationFn: (id: string) => apiJson(`${URL}?id=${encodeURIComponent(id)}`, { method: "DELETE" }), onSuccess: refresh });
  const test = useMutation({
    mutationFn: () => apiJson(`${URL}/test`, { method: "POST", body: { url, format } }),
    onSuccess: () => setNote({ tone: "ok", text: "Sent. Check where it should arrive." }),
    onError: (reason) => setNote({ tone: "bad", text: errorText(reason) }),
  });
  const toggle = (category: NotificationCategory) =>
    setCategories(categories.includes(category) ? categories.filter((c) => c !== category) : [...categories, category]);
  const label = (f: WebhookFormat) => FORMATS.find(([key]) => key === f)?.[1] ?? f;

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-[640px]">
        <DialogHeader>
          <DialogTitle>Add a webhook</DialogTitle>
          <DialogDescription>Homeio calls this address when something happens.</DialogDescription>
        </DialogHeader>
        {hooks.data?.length ? (
          <div className="flex flex-col overflow-hidden rounded-[18px] border border-line">
            {hooks.data.map((hook) => (
              <div key={hook.id} className="flex min-h-[56px] items-center gap-3 border-t border-line px-4 first:border-t-0">
                <span className="flex min-w-0 flex-grow flex-col">
                  <span className="truncate font-mono text-[13.5px] font-semibold">{hook.url}</span>
                  <span className="text-[12.5px] font-semibold text-fg-2">
                    {label(hook.format)} · {hook.categories.map((c) => KINDS.find(([key]) => key === c)?.[1] ?? c).join(", ")}
                  </span>
                </span>
                <button type="button" className={SECONDARY_BUTTON} disabled={remove.isPending} onClick={() => remove.mutate(hook.id)}>
                  Remove
                </button>
              </div>
            ))}
          </div>
        ) : null}
        <Field label="Address">
          <input className={`${FIELD} font-mono`} value={url} placeholder="https://discord.com/api/webhooks/…" onChange={(event) => setUrl(event.target.value)} />
        </Field>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Sends">
          <span className="mr-1.5 text-[14px] font-extrabold">Sends</span>
          {FORMATS.map(([key, text]) => (
            <button key={key} type="button" aria-pressed={format === key} onClick={() => setFormat(key)} className={cn("h-9 rounded-full px-3.5 text-[14px] font-extrabold", format === key ? "bg-accent-fill text-white" : "bg-bg text-fg")}>
              {text}
            </button>
          ))}
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-[14px] font-extrabold">When</legend>
          <div className="flex flex-col overflow-hidden rounded-[18px] border border-line">
            {KINDS.map(([key, text]) => (
              <label key={key} className="flex min-h-12 items-center gap-3 border-t border-line px-4 text-[15px] font-extrabold first:border-t-0">
                <input type="checkbox" className="size-5 accent-[#1A66E0]" checked={categories.includes(key)} onChange={() => toggle(key)} />
                {text}
              </label>
            ))}
          </div>
        </fieldset>
        <pre className="m-0 overflow-x-auto rounded-[14px] bg-bg px-3.5 py-3 font-mono text-[12.5px] leading-relaxed text-fg-2">{preview(format)}</pre>
        {note ? <Notice tone={note.tone === "ok" ? "info" : "bad"}>{note.text}</Notice> : null}
        <DialogFooter className="items-center">
          <button type="button" className="mr-auto text-[14px] font-bold text-link hover:underline disabled:opacity-50" disabled={!url.trim() || test.isPending} onClick={() => test.mutate()}>
            {test.isPending ? "Sending…" : "Send a test"}
          </button>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
            {hooks.data?.length ? "Done" : "Cancel"}
          </button>
          <button type="button" className={PRIMARY_BUTTON} disabled={!url.trim() || categories.length === 0 || add.isPending} onClick={() => add.mutate()}>
            {add.isPending ? "Adding…" : "Add webhook"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
