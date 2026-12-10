"use client";

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FIELD, Field, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON, errorText } from "@/modules/settings/components/settings-parts";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

// Users › Password › Change. The other devices are signed out once it is saved.

export function PasswordDialog({ onOpenChange, onChanged }: { onOpenChange: (open: boolean) => void; onChanged: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const mismatch = again.length > 0 && next !== again;
  const save = useMutation({
    mutationFn: async () => {
      const response = await fetch("/api/v1/auth/password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      if (!response.ok) {
        const json = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(json?.error ?? `Request failed (${response.status})`);
      }
    },
    onSuccess: () => {
      onChanged();
      onOpenChange(false);
    },
  });

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Change the password</DialogTitle>
          <DialogDescription>Your other devices are signed out once it is saved. This browser stays signed in.</DialogDescription>
        </DialogHeader>
        <form
          id="password-form"
          className="flex flex-col gap-3.5"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          <Field label="Current password">
            <input autoFocus type="password" autoComplete="current-password" className={FIELD} value={current} onChange={(event) => setCurrent(event.target.value)} />
          </Field>
          <Field label="New password" hint="At least 8 characters.">
            <input type="password" autoComplete="new-password" className={FIELD} value={next} onChange={(event) => setNext(event.target.value)} />
          </Field>
          <Field label="New password again" hint={mismatch ? "The two don’t match yet." : undefined}>
            <input type="password" autoComplete="new-password" className={FIELD} value={again} onChange={(event) => setAgain(event.target.value)} />
          </Field>
          {save.error ? <Notice tone="bad">{errorText(save.error)}</Notice> : null}
        </form>
        <DialogFooter>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
            Cancel
          </button>
          <button
            type="submit"
            form="password-form"
            className={PRIMARY_BUTTON}
            disabled={!current || next.length < 8 || next !== again || save.isPending}
          >
            {save.isPending ? "Saving…" : "Change password"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
