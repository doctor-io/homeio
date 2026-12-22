"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Check } from "@/components/icons/platform-icons";
import type { FileInfoResponse } from "@/lib/shared/contracts/files";
import { cn } from "@/lib/utils";
import { buildThumbUrl, getFileInfo } from "@/modules/files/hooks/files-api";
import { formatFileSize, getLargeFileIcon } from "@/modules/files/components/file-manager-presenters";
import type { ConflictChoice } from "@/modules/files/components/manager/file-manager-clipboard-actions";
import type { PasteConflictState } from "@/modules/files/components/manager/file-manager-state";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

// "Name conflict while moving" from the canvas: both items side by side, three
// answers, and one box to stop being asked for the rest.

const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "gif", "webp", "bmp"]);

function useInfo(path: string) {
  return useQuery({
    queryKey: ["files", "conflict-info", path],
    queryFn: () => getFileInfo(path) as Promise<FileInfoResponse>,
    staleTime: 10_000,
    retry: false,
  });
}

function folderName(path: string) {
  const segments = path.split("/").filter(Boolean);
  return segments.length > 0 ? segments[segments.length - 1]! : "Data";
}

/** The name "Keep both" gives, as the server picks it: "name (1).ext" first. */
function keepBothName(name: string, isFolder: boolean) {
  const dot = name.lastIndexOf(".");
  return !isFolder && dot > 0 ? `${name.slice(0, dot)} (1)${name.slice(dot)}` : `${name} (1)`;
}

function Side({
  label,
  path,
  info,
  badge,
}: {
  label: string;
  path: string;
  info: FileInfoResponse | undefined;
  badge: { text: string; tone: "neutral" | "ok" } | null;
}) {
  const name = path.split("/").pop() ?? path;
  const ext = (info?.ext ?? name.split(".").pop() ?? "").toLowerCase();
  const isImage = info?.type !== "folder" && IMAGE_EXTS.has(ext);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2 rounded-[18px] bg-bg p-3">
      <span className="text-xs font-extrabold text-fg-2">{label}</span>
      <span className="flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-xl bg-surface-2">
        {info && isImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={buildThumbUrl(path, Date.parse(info.modifiedAt))} alt="" className="size-full object-cover" />
        ) : info?.type === "folder" ? (
          <HomeioIcon name="folder-data" size={56} />
        ) : (
          getLargeFileIcon({ name, path, type: "file", ext, modified: "", modifiedAt: "", mtimeMs: 0 })
        )}
      </span>
      <span className="truncate text-sm font-extrabold">{name}</span>
      <span className="truncate text-[13px] font-semibold text-fg-2">
        {info
          ? [
              info.type === "folder" ? "Folder" : formatFileSize(info.sizeBytes),
              new Date(info.modifiedAt).toLocaleDateString(undefined, { day: "numeric", month: "long" }),
            ].join(" · ")
          : " "}
      </span>
      {badge ? (
        <span
          className={cn(
            "inline-flex h-6 items-center self-start rounded-full px-2.5 text-xs font-extrabold",
            badge.tone === "ok" ? "bg-ok-soft text-ok-ink" : "bg-surface-2 text-fg-2",
          )}
        >
          {badge.text}
        </span>
      ) : null}
    </div>
  );
}

export function ConflictDialog({
  conflict,
  onResolve,
}: {
  conflict: PasteConflictState;
  onResolve: (choice: ConflictChoice | "stop", forRest: boolean) => void;
}) {
  const { job, index, conflictName } = conflict;
  const [choice, setChoice] = useState<ConflictChoice>("keep-both");
  const [forRest, setForRest] = useState(false);
  const sourcePath = job.sourcePaths[index]!;
  const targetPath = job.destinationPath ? `${job.destinationPath}/${conflictName}` : conflictName;
  const source = useInfo(sourcePath).data;
  const target = useInfo(targetPath).data;
  const left = job.sourcePaths.length - index - 1;
  const moving = job.operation === "move" ? "Moving" : "Copying";
  const being = job.operation === "move" ? "Being moved" : "Being copied";

  let olderNewer: { target: string; source: string } | null = null;
  if (source && target && source.modifiedAt !== target.modifiedAt) {
    const sourceNewer = source.modifiedAt > target.modifiedAt;
    olderNewer = { target: sourceNewer ? "Older" : "Newer", source: sourceNewer ? "Newer" : "Older" };
  }

  const options: { value: ConflictChoice; title: string; hint: string }[] = [
    { value: "replace", title: "Replace", hint: `Keep only the ${job.operation === "move" ? "moved" : "copied"} one` },
    { value: "keep-both", title: "Keep both", hint: `Saved as ${keepBothName(conflictName, source?.type === "folder")}` },
    { value: "skip", title: "Skip", hint: "Leave this one where it is" },
  ];

  return (
    <div className="homeio-anim-overlay absolute inset-0 z-[206] flex items-center justify-center bg-scrim px-4 backdrop-blur-[4px]" data-state="open">
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Files already exist"
        data-state="open"
        className="homeio-anim-dialog flex max-h-full w-full max-w-[620px] flex-col gap-[18px] overflow-y-auto rounded-[28px] bg-surface px-7 pt-7 pb-6 font-sans text-fg shadow-[var(--shadow-panel)]"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onResolve("stop", false);
          }
        }}
      >
        <div className="flex flex-col gap-1">
          <span className="text-[13px] font-extrabold text-accent-ink">
            {moving} {job.sourcePaths.length === 1 ? "1 item" : `${job.sourcePaths.length} items`}
            {index > 0 ? ` · ${index} done` : ""}
          </span>
          <h1 className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">
            “{conflictName}” is already in {folderName(job.destinationPath)}
          </h1>
        </div>

        <div className="flex gap-2.5">
          <Side
            label="Already there"
            path={targetPath}
            info={target}
            badge={olderNewer ? { text: olderNewer.target, tone: olderNewer.target === "Newer" ? "ok" : "neutral" } : null}
          />
          <Side
            label={being}
            path={sourcePath}
            info={source}
            badge={olderNewer ? { text: olderNewer.source, tone: olderNewer.source === "Newer" ? "ok" : "neutral" } : null}
          />
        </div>

        <div role="radiogroup" aria-label="What to do" className="flex flex-col gap-2 sm:flex-row">
          {options.map((option) => {
            const checked = choice === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={checked}
                onClick={() => setChoice(option.value)}
                className={cn(
                  "flex flex-1 flex-col gap-1 rounded-2xl border-2 px-3.5 py-3 text-left transition-colors",
                  checked ? "border-accent-fill bg-accent-soft" : "border-line hover:bg-hover",
                )}
              >
                <span className="flex items-center gap-2 text-[15px] font-extrabold">
                  <span
                    className={cn(
                      "size-[18px] shrink-0 rounded-full",
                      checked ? "border-[6px] border-accent-fill" : "border-2 border-fg-2",
                    )}
                  />
                  {option.title}
                </span>
                <span className="truncate text-[13px] font-semibold text-fg-2">{option.hint}</span>
              </button>
            );
          })}
        </div>

        {left > 0 ? (
          <button
            type="button"
            role="checkbox"
            aria-checked={forRest}
            onClick={() => setForRest((value) => !value)}
            className="flex items-center gap-2.5 self-start text-sm font-bold"
          >
            <span
              className={cn(
                "flex size-[22px] items-center justify-center rounded-[7px] border-2",
                forRest ? "border-accent-fill bg-accent-fill text-white" : "border-fg-3",
              )}
            >
              {forRest ? <Check className="size-3.5" strokeWidth={3.4} /> : null}
            </span>
            Do the same for {left === 1 ? "the other item" : `the other ${left} items`}
          </button>
        ) : null}

        <div className="flex justify-end gap-2.5">
          <button
            type="button"
            onClick={() => onResolve("stop", false)}
            className="h-11 rounded-full bg-surface-2 px-5 text-[15px] font-bold whitespace-nowrap transition-colors hover:bg-surface-3"
          >
            Stop {job.operation === "move" ? "moving" : "copying"}
          </button>
          <button
            type="button"
            autoFocus
            onClick={() => onResolve(choice, forRest)}
            className="h-11 rounded-full bg-accent-fill px-5 text-[15px] font-extrabold whitespace-nowrap text-white transition-[filter] hover:brightness-110"
          >
            Continue
          </button>
        </div>
      </section>
    </div>
  );
}
