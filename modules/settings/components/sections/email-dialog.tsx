"use client";

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { SmtpConfig, SmtpSecurity } from "@/lib/shared/contracts/notifications";
import { Field, FIELD, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON, errorText } from "@/modules/settings/components/settings-parts";
import { apiJson } from "@/modules/settings/components/sections/settings-api";
import { cn } from "@/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

export const EMAIL_KEY = ["settings", "email"] as const;
const URL = "/api/v1/settings/email";
const SECURITY: [SmtpSecurity, string, number][] = [
  ["starttls", "STARTTLS", 587],
  ["tls", "SSL/TLS", 465],
  ["none", "None", 25],
];

export function useEmail() {
  return useQuery({ queryKey: EMAIL_KEY, queryFn: () => apiJson<SmtpConfig>(URL) });
}

export function useSaveEmail() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: Partial<SmtpConfig> & { password?: string }) => apiJson<SmtpConfig>(URL, { method: "PUT", body }),
    onSuccess: (data) => queryClient.setQueryData(EMAIL_KEY, data),
  });
}

/** Board CSet21_email. */
export function EmailDialog({ saved, onOpenChange }: { saved: SmtpConfig; onOpenChange: (open: boolean) => void }) {
  const save = useSaveEmail();
  const [draft, setDraft] = useState({ host: saved.host, port: String(saved.port), security: saved.security, username: saved.username, from: saved.from });
  // Null while untouched, so an empty box does not clear the saved password.
  const [password, setPassword] = useState<string | null>(null);
  const [note, setNote] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const test = useMutation({
    mutationFn: () => apiJson(`${URL}/test`, { method: "POST" }),
    onSuccess: () => setNote({ tone: "ok", text: `Sent to ${draft.from}. Check the inbox.` }),
    onError: (reason) => setNote({ tone: "bad", text: errorText(reason) }),
  });
  const body = () => ({ ...draft, port: Number.parseInt(draft.port, 10) || 587, alerts: saved.alerts, ...(password === null ? {} : { password }) });

  async function saveThen(next?: () => void) {
    setNote(null);
    try {
      await save.mutateAsync(body());
      setPassword(null);
      next?.();
    } catch (reason) {
      setNote({ tone: "bad", text: errorText(reason) });
    }
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-[620px]">
        <DialogHeader>
          <DialogTitle>Email</DialogTitle>
          <DialogDescription>For alerts and invitations. Any mail account that allows SMTP.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-[3fr_1fr] gap-3">
          <Field label="Server">
            <input className={`${FIELD} font-mono`} value={draft.host} placeholder="smtp.gmail.com" onChange={(event) => setDraft({ ...draft, host: event.target.value })} />
          </Field>
          <Field label="Port">
            <input className={`${FIELD} font-mono`} inputMode="numeric" value={draft.port} onChange={(event) => setDraft({ ...draft, port: event.target.value })} />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Security">
          <span className="mr-1.5 text-[14px] font-extrabold">Security</span>
          {SECURITY.map(([key, text, port]) => (
            <button
              key={key}
              type="button"
              aria-pressed={draft.security === key}
              onClick={() => setDraft({ ...draft, security: key, port: String(port) })}
              className={cn("h-9 rounded-full px-3.5 text-[14px] font-extrabold", draft.security === key ? "bg-accent-fill text-white" : "bg-bg text-fg")}
            >
              {text}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Username">
            <input className={FIELD} value={draft.username} autoComplete="off" onChange={(event) => setDraft({ ...draft, username: event.target.value })} />
          </Field>
          <Field label="Password">
            <input className={FIELD} type="password" autoComplete="new-password" value={password ?? ""} placeholder={saved.hasPassword ? "•••••••• saved" : ""} onChange={(event) => setPassword(event.target.value)} />
          </Field>
        </div>
        <Field label="Send as" hint="Gmail and Outlook want an app password, not your usual one.">
          <input className={FIELD} value={draft.from} placeholder="Homeio <you@example.com>" onChange={(event) => setDraft({ ...draft, from: event.target.value })} />
        </Field>
        {note ? <Notice tone={note.tone === "ok" ? "info" : "bad"}>{note.text}</Notice> : null}
        <DialogFooter className="items-center">
          <button
            type="button"
            className="mr-auto text-[14px] font-bold text-link hover:underline disabled:opacity-50"
            disabled={!draft.host || !draft.from || test.isPending || save.isPending}
            onClick={() => void saveThen(() => test.mutate())}
          >
            {test.isPending ? "Sending…" : "Send a test email"}
          </button>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
            Cancel
          </button>
          <button type="button" className={PRIMARY_BUTTON} disabled={save.isPending} onClick={() => void saveThen(() => onOpenChange(false))}>
            {save.isPending ? "Saving…" : "Save"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
