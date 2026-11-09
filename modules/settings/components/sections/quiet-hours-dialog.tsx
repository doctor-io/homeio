"use client";

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import type { QuietHours } from "@/lib/shared/contracts/notifications";
import { Field, FIELD, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON, errorText } from "@/modules/settings/components/settings-parts";
import { apiJson } from "@/modules/settings/components/sections/settings-api";
import { cn } from "@/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

export const QUIET_KEY = ["settings", "quiet-hours"] as const;
const URL = "/api/v1/settings/quiet-hours";
// Monday first, as the board draws them; values are Date.getDay().
const DAYS = [
  [1, "Mo"],
  [2, "Tu"],
  [3, "We"],
  [4, "Th"],
  [5, "Fr"],
  [6, "Sa"],
  [0, "Su"],
] as const;

export function useQuietHours() {
  return useQuery({ queryKey: QUIET_KEY, queryFn: () => apiJson<QuietHours>(URL) });
}

export function describeQuiet(hours: QuietHours) {
  const every = hours.days.length === 7 ? "Every night" : hours.days.length === 5 && !hours.days.includes(0) && !hours.days.includes(6) ? "Weeknights" : "Some nights";
  return `${every} from ${hours.from} to ${hours.to}.`;
}

/** Board CSet21_quiet. */
export function QuietHoursDialog({ saved, onOpenChange }: { saved: QuietHours; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<QuietHours>({ ...saved, enabled: true });
  const save = useMutation({
    mutationFn: () => apiJson<QuietHours>(URL, { method: "PUT", body: draft }),
    onSuccess: (data) => (queryClient.setQueryData(QUIET_KEY, data), onOpenChange(false)),
  });
  const toggleDay = (day: number) =>
    setDraft({ ...draft, days: draft.days.includes(day) ? draft.days.filter((d) => d !== day) : [...draft.days, day] });

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[580px]">
        <DialogHeader>
          <DialogTitle>Quiet hours</DialogTitle>
          <DialogDescription>The phone stays silent. Alerts wait in the list until morning.</DialogDescription>
        </DialogHeader>
        <label className="flex items-center justify-between gap-3">
          <span className="flex flex-col">
            <span className="text-[15px] font-extrabold">Quiet hours</span>
            <span className="text-[13px] font-semibold text-fg-2">For every phone and email</span>
          </span>
          <Switch checked={draft.enabled} onCheckedChange={(enabled) => setDraft({ ...draft, enabled })} aria-label="Quiet hours" />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <Field label="From">
            <input type="time" className={FIELD} value={draft.from} onChange={(event) => setDraft({ ...draft, from: event.target.value })} />
          </Field>
          <Field label="To">
            <input type="time" className={FIELD} value={draft.to} onChange={(event) => setDraft({ ...draft, to: event.target.value })} />
          </Field>
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Days">
          {DAYS.map(([day, label]) => (
            <button
              key={day}
              type="button"
              aria-pressed={draft.days.includes(day)}
              onClick={() => toggleDay(day)}
              className={cn("size-10 rounded-full text-[13px] font-extrabold", draft.days.includes(day) ? "bg-accent-fill text-white" : "bg-bg text-fg")}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="flex items-center justify-between gap-3">
          <span className="flex flex-col">
            <span className="text-[15px] font-extrabold">Still ring when an app crashes</span>
            <span className="text-[13px] font-semibold text-fg-2">Only red alerts break the silence</span>
          </span>
          <Switch checked={draft.ringErrors} onCheckedChange={(ringErrors) => setDraft({ ...draft, ringErrors })} aria-label="Still ring when an app crashes" />
        </label>
        {save.error ? <Notice tone="bad">{errorText(save.error)}</Notice> : null}
        <DialogFooter className="items-center">
          <span className="mr-auto text-[13px] font-semibold text-fg-2">{draft.enabled ? describeQuiet(draft) : "Off: alerts ring at any hour."}</span>
          <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
            Cancel
          </button>
          <button type="button" className={PRIMARY_BUTTON} disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : "Save"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
