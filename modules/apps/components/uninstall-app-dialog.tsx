"use client";

import { AppTile, HomeioIcon } from "@/components/icons/homeio-icon";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useState } from "react";

type UninstallAppDialogProps = {
  open: boolean;
  appName: string | null;
  /** The app's logo, when the caller knows it. */
  logoUrl?: string | null;
  /** Where the app keeps its data on the server, when known. */
  dataPath?: string | null;
  isSubmitting: boolean;
  error: string | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: (input: { deleteData: boolean }) => Promise<void>;
};

function Choice({
  checked,
  danger,
  title,
  detail,
  onSelect,
}: {
  checked: boolean;
  danger?: boolean;
  title: string;
  detail: string;
  onSelect: () => void;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer gap-3 rounded-[18px] border-2 px-4 py-3.5",
        checked ? (danger ? "border-danger bg-danger-soft" : "border-accent-fill bg-accent-soft") : "border-line hover:bg-hover",
      )}
    >
      <input type="radio" name="uninstall-data" className="peer sr-only" checked={checked} onChange={onSelect} />
      <span
        aria-hidden
        className={cn(
          "mt-px size-5 shrink-0 rounded-full peer-focus-visible:ring-[3px] peer-focus-visible:ring-ring/40",
          checked ? (danger ? "border-[6px] border-danger" : "border-[6px] border-accent-fill") : "border-2 border-fg-2",
        )}
      />
      <span className="flex flex-col gap-[3px]">
        <span className={cn("text-[15px] font-extrabold", danger ? "text-danger-ink" : "text-fg")}>{title}</span>
        <span className="text-[13px] font-semibold text-fg-2">{detail}</span>
      </span>
    </label>
  );
}

/** "Uninstall an app": keep its data by default, or erase it too, said plainly. */
export function UninstallAppDialog({
  open,
  appName,
  logoUrl,
  dataPath,
  isSubmitting,
  error,
  onOpenChange,
  onConfirm,
}: UninstallAppDialogProps) {
  const [deleteData, setDeleteData] = useState(false);
  const name = appName ?? "this app";
  const where = dataPath ? ` stay in ${dataPath}` : " stay on the data disk";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setDeleteData(false);
        onOpenChange(next);
      }}
    >
      <DialogContent showCloseButton={false} className="gap-[18px] p-7 pb-6 font-sans sm:max-w-[560px]">
        <div className="flex items-center gap-4">
          <AppTile src={logoUrl ?? null} size={64} fallback={<HomeioIcon name="apps" size={42} />} />
          <div className="flex min-w-0 flex-col gap-1">
            <DialogTitle className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">Uninstall {name}?</DialogTitle>
            <DialogDescription className="text-[15px] font-medium text-fg-2">
              It stops, and disappears from your apps and the taskbar.
            </DialogDescription>
          </div>
        </div>
        <div role="radiogroup" aria-label="Its data" className="flex flex-col gap-2">
          <Choice
            checked={!deleteData}
            title="Keep its data"
            detail={`Its files and settings${where}. Reinstall later and everything is back.`}
            onSelect={() => setDeleteData(false)}
          />
          <Choice
            checked={deleteData}
            danger
            title="Delete its data too"
            detail={`Erases everything ${name} stored${dataPath ? ` in ${dataPath}` : ""}. This cannot be undone.`}
            onSelect={() => setDeleteData(true)}
          />
        </div>
        {error ? (
          <p role="alert" className="rounded-2xl bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2.5">
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            disabled={isSubmitting}
            className="h-11 rounded-full bg-surface-2 px-5 text-[15px] font-bold hover:bg-surface-3 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void onConfirm({ deleteData })}
            disabled={isSubmitting || !appName}
            className="h-11 rounded-full bg-[#D92D20] px-5 text-[15px] font-extrabold text-white hover:brightness-110 disabled:opacity-50"
          >
            {isSubmitting ? "Uninstalling…" : "Uninstall"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
