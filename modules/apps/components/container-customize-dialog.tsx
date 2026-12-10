"use client";

import { AppTile } from "@/components/icons/homeio-icon";
import { Container } from "@/components/icons/platform-icons";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { ContainerCustomization } from "@/lib/shared/contracts/docker";
import { useContainerCustomization } from "@/modules/apps/hooks/useContainerCustomization";
import { useId, useState } from "react";
import { toast } from "sonner";

const FIELD =
  "h-12 w-full min-w-0 rounded-[14px] border border-line-strong bg-surface px-4 text-[15px] font-semibold text-fg outline-none focus:border-accent-fill focus:ring-[3px] focus:ring-ring/30 aria-[invalid=true]:border-danger-ink";

function isHttpUrl(value: string) {
  if (value.length === 0) return true;
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * "How it shows in Homeio" for a container someone else runs: its compose
 * file is not Homeio's to edit, so only the name, icon and link change.
 */
export function ContainerCustomizeDialog({
  containerName,
  current,
  open,
  onOpenChange,
}: {
  containerName: string;
  current: ContainerCustomization;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const save = useContainerCustomization(containerName);
  const id = useId();
  const [displayName, setDisplayName] = useState(current.displayName ?? "");
  const [iconUrl, setIconUrl] = useState(current.iconUrl ?? "");
  const [dashboardUrl, setDashboardUrl] = useState(current.dashboardUrl ?? "");
  const iconValid = isHttpUrl(iconUrl.trim());
  const linkValid = isHttpUrl(dashboardUrl.trim());

  async function submit(next: ContainerCustomization) {
    try {
      await save.mutateAsync(next);
      toast.success(`${next.displayName ?? containerName} saved`);
      onOpenChange(false);
    } catch {
      // Shown under the fields.
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="gap-[18px] p-7 pb-6 font-sans sm:max-w-[600px]">
        <form
          className="flex flex-col gap-[18px]"
          onSubmit={(event) => {
            event.preventDefault();
            if (!iconValid || !linkValid) return;
            void submit({
              displayName: displayName.trim() || null,
              iconUrl: iconUrl.trim() || null,
              dashboardUrl: dashboardUrl.trim() || null,
            });
          }}
        >
          <div className="flex items-center gap-4">
            <AppTile
              src={iconValid && iconUrl.trim() ? iconUrl.trim() : null}
              size={64}
              className="shadow-[0_4px_14px_rgba(0,0,0,0.14)]"
              fallback={<Container className="size-8 text-fg-2" />}
            />
            <div className="flex min-w-0 flex-col gap-1">
              <DialogTitle className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">How it shows in Homeio</DialogTitle>
              <DialogDescription className="text-[15px] font-medium text-fg-2">
                Container <span className="font-mono text-sm">{containerName}</span> · only its name, icon and link here change
              </DialogDescription>
            </div>
          </div>
          <label className="flex flex-col gap-2 text-sm font-extrabold">
            Name
            <input autoFocus className={FIELD} value={displayName} placeholder={containerName} onChange={(event) => setDisplayName(event.target.value)} />
          </label>
          <div className="flex flex-col gap-2">
            <label htmlFor={`${id}-icon`} className="text-sm font-extrabold">
              Icon
            </label>
            <input
              id={`${id}-icon`}
              aria-describedby={`${id}-icon-hint`}
              type="url"
              className={FIELD}
              value={iconUrl}
              placeholder="https://…/icon.png"
              aria-invalid={!iconValid}
              onChange={(event) => setIconUrl(event.target.value)}
            />
            <span id={`${id}-icon-hint`} className="text-[13px] font-semibold text-fg-2">
              {iconValid ? "An image address. Leave it empty for the default icon." : "Use an address starting with http:// or https://."}
            </span>
          </div>
          <div className="flex flex-col gap-2">
            <label htmlFor={`${id}-link`} className="text-sm font-extrabold">
              Opens at
            </label>
            <input
              id={`${id}-link`}
              aria-describedby={`${id}-link-hint`}
              type="url"
              className={FIELD}
              value={dashboardUrl}
              placeholder="http://homeio.local:9000"
              aria-invalid={!linkValid}
              onChange={(event) => setDashboardUrl(event.target.value)}
            />
            <span id={`${id}-link-hint`} className="text-[13px] font-semibold text-fg-2">
              {linkValid ? "Clicking the app opens this address." : "Use an address starting with http:// or https://."}
            </span>
          </div>
          {save.error ? (
            <p role="alert" className="rounded-2xl bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink">
              {save.error.message}
            </p>
          ) : null}
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={save.isPending}
              onClick={() => void submit({ displayName: null, iconUrl: null, dashboardUrl: null })}
              className="h-11 rounded-full px-4 text-[15px] font-extrabold text-link hover:underline disabled:opacity-50"
            >
              Reset
            </button>
            <span className="flex-1" />
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="h-11 rounded-full bg-surface-2 px-5 text-[15px] font-bold hover:bg-surface-3"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={save.isPending || !iconValid || !linkValid}
              className="h-11 rounded-full bg-accent-fill px-[22px] text-[15px] font-extrabold text-white hover:brightness-110 disabled:opacity-50"
            >
              {save.isPending ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
