"use client";

import { AlertTriangle } from "@/components/icons/platform-icons";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/progress";
import { formatBytesCompact } from "@/lib/client/format";
import type { UnmanagedContainerDetails } from "@/lib/shared/contracts/docker";
import { ContainerDialogHeader } from "@/modules/apps/components/adopt-container-dialog";
import { useContainerDetails, useRemoveContainer } from "@/modules/apps/hooks/useUnmanagedContainers";
import { useState } from "react";
import { toast } from "sonner";

const MONO = "font-mono text-[13.5px] font-medium";
const size = (bytes: number | null) => (bytes ? formatBytesCompact(bytes, 0) : "");

type Choice = { deleteVolumes: boolean; setDeleteVolumes: (on: boolean) => void; deleteImage: boolean; setDeleteImage: (on: boolean) => void };

/** The two checkboxes of the board: its volumes (when it has any) and its image. */
function removeOptions(data: UnmanagedContainerDetails, choice: Choice) {
  const volumes = data.mounts.filter((mount) => mount.kind === "volume");
  const several = volumes.length > 1;
  const options = [];
  if (volumes.length) {
    options.push({
      key: "data",
      title: "Also delete its data",
      text: `${several ? "Volumes" : "Volume"} ${volumes.map((mount) => mount.source).join(", ")}. What ${several ? "they hold" : "it holds"} is lost for good.`,
      size: size(volumes.reduce((sum, mount) => sum + (mount.sizeBytes ?? 0), 0)),
      checked: choice.deleteVolumes,
      disabled: false,
      onChange: choice.setDeleteVolumes,
    });
  }
  options.push({
    key: "image",
    title: "Also delete its image",
    text: data.imageUsedElsewhere
      ? `${data.image}. Another container uses it, so it stays.`
      : `${data.image}, when no other container uses it. Downloaded again if needed.`,
    size: size(data.imageSizeBytes),
    checked: choice.deleteImage && !data.imageUsedElsewhere,
    disabled: data.imageUsedElsewhere,
    onChange: choice.setDeleteImage,
  });
  return options;
}

/** "Remove …?" (board Remove a container): the container always, its volumes and image when asked. */
export function RemoveContainerDialog({
  containerName,
  displayName,
  iconUrl,
  open,
  onOpenChange,
}: {
  containerName: string;
  displayName: string;
  iconUrl: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const details = useContainerDetails(open ? containerName : null);
  const remove = useRemoveContainer();
  const [deleteVolumes, setDeleteVolumes] = useState(false);
  const [deleteImage, setDeleteImage] = useState(true);

  const data = details.data;
  const volumes = data?.mounts.filter((mount) => mount.kind === "volume") ?? [];
  const binds = data?.mounts.filter((mount) => mount.kind === "bind") ?? [];
  const imageLocked = data?.imageUsedElsewhere ?? false;
  const options = data ? removeOptions(data, { deleteVolumes, setDeleteVolumes, deleteImage, setDeleteImage }) : [];

  function submit() {
    remove.mutate(
      { containerName, deleteVolumes: deleteVolumes && volumes.length > 0, deleteImage: deleteImage && !imageLocked },
      {
        onSuccess: (result) => {
          if (result.keptVolumes.length) {
            toast(`${displayName} is removed. Kept ${result.keptVolumes.join(", ")}: another container uses them.`);
          } else {
            toast.success(`${displayName} is removed`);
          }
          onOpenChange(false);
        },
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="gap-[18px] p-7 pb-6 font-sans sm:max-w-[620px]">
        <ContainerDialogHeader iconUrl={iconUrl} title={`Remove ${displayName}?`}>
          Stops and deletes the container <span className={MONO}>{containerName}</span>. Homeio didn’t deploy it, so check nothing else needs it.
        </ContainerDialogHeader>
        {data ? (
          <>
            <div className="flex flex-col rounded-[18px] bg-surface-2 px-4 py-1">
              {options.map((option, index) => (
                <label key={option.key} className={`flex items-start gap-3.5 py-3.5 ${index ? "border-t border-line" : ""} ${option.disabled ? "opacity-60" : ""}`}>
                  <input
                    type="checkbox"
                    checked={option.checked}
                    disabled={option.disabled}
                    onChange={(event) => option.onChange(event.target.checked)}
                    className="mt-px size-5 shrink-0 accent-accent-fill"
                  />
                  <span className="flex flex-col gap-1">
                    <span className="text-[15px] font-extrabold">{option.title}</span>
                    <span className="text-[13.5px] leading-snug font-semibold text-fg-2 break-all">{option.text}</span>
                  </span>
                  <span className="ml-auto text-sm font-bold whitespace-nowrap text-fg-2">{option.size}</span>
                </label>
              ))}
            </div>
            {binds.length ? (
              <span className="text-sm leading-normal font-semibold text-fg-2">
                Folders on your disks, like <span className={MONO}>{binds.map((mount) => mount.source).join(", ")}</span>, are never deleted from here.
              </span>
            ) : null}
            {data.composeWorkingDir ? (
              <div className="flex gap-3 rounded-2xl bg-warn-soft px-4 py-3.5 text-warn-ink">
                <AlertTriangle className="mt-px size-5 shrink-0" />
                <span className="text-sm leading-normal font-semibold text-fg">
                  A compose file in <span className={MONO}>{data.composeWorkingDir}</span> started it. Running it again brings {displayName} back.
                </span>
              </div>
            ) : null}
          </>
        ) : details.error ? (
          <p role="alert" className="rounded-2xl bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink">
            {details.error.message}
          </p>
        ) : (
          <Spinner size={22} label="Reading the container" />
        )}
        {remove.error ? (
          <p role="alert" className="rounded-2xl bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink">
            {remove.error.message}
          </p>
        ) : null}
        <div className="flex items-center gap-2.5">
          <span className="flex-1" />
          <button type="button" onClick={() => onOpenChange(false)} className="h-11 rounded-full bg-surface-2 px-5 text-[15px] font-bold hover:bg-surface-3">
            Cancel
          </button>
          <button
            type="button"
            disabled={!data || remove.isPending}
            onClick={submit}
            className="h-11 rounded-full bg-danger-fill px-[22px] text-[15px] font-extrabold text-white hover:brightness-110 disabled:opacity-50"
          >
            {remove.isPending ? "Removing…" : "Remove"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
