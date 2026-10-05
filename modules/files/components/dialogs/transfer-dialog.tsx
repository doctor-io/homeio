"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { ChevronRight, Loader2 } from "@/components/icons/platform-icons";
import { cn } from "@/lib/utils";
import {
  normalizePathForDisplay,
  type FileEntry,
} from "@/modules/files/components/file-manager-presenters";
import { toFilePath, useCreateFolder, useFilesDirectory } from "@/modules/files/hooks/useFiles";
import { useState } from "react";

// "Move or copy to…" from the canvas: places on the left, the folders of the
// one being browsed on the right, the destination spelled out at the bottom.

const PLACES: { name: string; icon: HomeioIconName; path: string[] }[] = [
  { name: "Data", icon: "folder-data", path: [] },
  { name: "Documents", icon: "folder-documents", path: ["Documents"] },
  { name: "Downloads", icon: "folder-downloads", path: ["Download"] },
  { name: "Media", icon: "folder-media", path: ["Media"] },
  { name: "Apps", icon: "apps", path: ["AppData"] },
  { name: "Shared", icon: "network", path: ["Shared"] },
];

function samePath(a: string[], b: string[]) {
  return a.length === b.length && a.every((segment, index) => segment === b[index]);
}

function describe(entries: FileEntry[]) {
  if (entries.length === 1) return `“${entries[0]!.name}”`;
  return entries.every((entry) => entry.type === "folder") ? `${entries.length} folders` : `${entries.length} items`;
}

export function TransferDialog({
  entries,
  initialOperation,
  startPath,
  onCancel,
  onConfirm,
}: {
  entries: FileEntry[];
  initialOperation: "copy" | "move";
  /** Where browsing starts: the folder the items are in. */
  startPath: string[];
  onCancel: () => void;
  onConfirm: (operation: "copy" | "move", destinationPath: string) => void;
}) {
  const [operation, setOperation] = useState(initialOperation);
  const [browsePath, setBrowsePath] = useState<string[]>(startPath);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [newFolderName, setNewFolderName] = useState<string | null>(null);
  const directory = useFilesDirectory(browsePath);
  const createFolder = useCreateFolder();

  const movingPaths = new Set(entries.map((entry) => entry.path));
  const folders = (directory.data?.entries ?? [])
    .filter((entry) => entry.type === "folder")
    .sort((a, b) => a.name.localeCompare(b.name));
  const destination = picked ?? browsePath;
  const destinationLabel = ["Data", ...normalizePathForDisplay(destination)].join(" › ");
  const verb = operation === "move" ? "Move" : "Copy";

  function open(path: string[]) {
    setBrowsePath(path);
    setPicked(null);
    setNewFolderName(null);
  }

  async function submitNewFolder() {
    const name = newFolderName?.trim();
    if (!name) {
      setNewFolderName(null);
      return;
    }
    try {
      await createFolder.mutateAsync({ parentPath: toFilePath(browsePath), name });
      open([...browsePath, name]);
    } catch {
      // The name is kept so it can be fixed; the folder list shows what exists.
    }
  }

  return (
    <div
      className="homeio-anim-overlay absolute inset-0 z-[205] flex items-center justify-center bg-scrim px-4 backdrop-blur-[4px]"
      data-state="open"
      onClick={onCancel}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={`${verb} ${describe(entries)}`}
        data-state="open"
        className="homeio-anim-dialog flex max-h-full w-full max-w-[640px] flex-col gap-4 rounded-[28px] bg-surface p-6 font-sans text-fg shadow-[var(--shadow-panel)]"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onCancel();
          }
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <h1 className="min-w-0 truncate text-[28px] leading-tight font-extrabold tracking-[-0.02em]">
            {verb} {describe(entries)} to…
          </h1>
          <div role="group" aria-label="Move or copy" className="flex shrink-0 gap-0.5 rounded-[20px] bg-surface-2 p-1">
            {(["move", "copy"] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={operation === value}
                onClick={() => setOperation(value)}
                className={cn(
                  "h-[34px] rounded-[17px] px-[18px] text-sm font-bold transition-colors",
                  operation === value ? "bg-surface text-fg shadow-[var(--shadow-hairline)]" : "text-fg-2 hover:text-fg",
                )}
              >
                {value === "move" ? "Move" : "Copy"}
              </button>
            ))}
          </div>
        </div>

        <div className="flex h-[330px] min-h-0 gap-3">
          <nav aria-label="Places" className="hidden w-[180px] shrink-0 flex-col gap-0.5 rounded-[18px] bg-bg p-2 sm:flex">
            {PLACES.map((place) => {
              const active = browsePath[0] === place.path[0] && (place.path.length > 0 || browsePath.length === 0);
              return (
                <button
                  key={place.name}
                  type="button"
                  onClick={() => open(place.path)}
                  className={cn(
                    "flex h-10 items-center gap-2.5 rounded-xl px-2.5 text-left text-sm transition-colors",
                    active ? "bg-surface font-extrabold shadow-[var(--shadow-hairline)]" : "font-semibold hover:bg-hover",
                  )}
                >
                  <HomeioIcon name={place.icon} size={22} />
                  {place.name}
                </button>
              );
            })}
          </nav>

          <div className="flex min-w-0 flex-1 flex-col gap-1.5 overflow-hidden rounded-[18px] bg-bg p-2.5">
            <nav aria-label="Folder" className="flex min-w-0 shrink-0 flex-wrap items-center gap-1.5 px-1.5 pt-1 pb-2 text-sm font-bold text-fg-2">
              <button type="button" onClick={() => open([])} className={cn("hover:text-fg", browsePath.length === 0 && "text-fg")}>
                Data
              </button>
              {browsePath.map((segment, index) => (
                <span key={`${segment}-${index}`} className="flex items-center gap-1.5">
                  <ChevronRight className="size-3.5" />
                  <button
                    type="button"
                    onClick={() => open(browsePath.slice(0, index + 1))}
                    className={cn("max-w-36 truncate hover:text-fg", index === browsePath.length - 1 && "text-fg")}
                  >
                    {normalizePathForDisplay([segment])[0]}
                  </button>
                </span>
              ))}
            </nav>

            <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto">
              {directory.isLoading ? (
                <span className="flex flex-1 items-center justify-center text-fg-3">
                  <Loader2 className="size-5 animate-spin" />
                </span>
              ) : directory.isError ? (
                <span className="flex flex-1 items-center justify-center px-6 text-center text-sm font-semibold text-fg-2">
                  This folder can’t be opened.
                </span>
              ) : folders.length === 0 && newFolderName === null ? (
                <span className="flex flex-1 items-center justify-center px-6 text-center text-sm font-semibold text-fg-2">
                  No folders here. {verb} into {browsePath.length ? "this one" : "Data"}, or make a new one.
                </span>
              ) : (
                folders.map((folder) => {
                  const path = folder.path.split("/");
                  const isPicked = picked !== null && samePath(picked, path);
                  // A folder can't receive itself.
                  const disabled = movingPaths.has(folder.path);
                  return (
                    <div
                      key={folder.path}
                      className={cn(
                        "flex h-[50px] shrink-0 items-center gap-1 rounded-[14px] pr-1 transition-colors",
                        isPicked ? "bg-accent-soft text-accent-ink" : "hover:bg-hover",
                        disabled && "opacity-45",
                      )}
                    >
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => setPicked(isPicked ? null : path)}
                        onDoubleClick={() => open(path)}
                        aria-pressed={isPicked}
                        className="flex h-full min-w-0 flex-1 items-center gap-3 pl-3 text-left text-[15px] disabled:cursor-not-allowed"
                      >
                        <HomeioIcon name="folder-data" size={30} />
                        <span className={cn("truncate", isPicked ? "font-extrabold" : "font-semibold")}>{folder.name}</span>
                      </button>
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`Open ${folder.name}`}
                        onClick={() => open(path)}
                        className="flex size-9 shrink-0 items-center justify-center rounded-full text-fg-2 hover:bg-hover hover:text-fg disabled:pointer-events-none"
                      >
                        <ChevronRight className="size-4" />
                      </button>
                    </div>
                  );
                })
              )}
              {newFolderName !== null ? (
                <form
                  className="flex h-[50px] shrink-0 items-center gap-3 rounded-[14px] bg-surface pl-3 pr-1.5"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void submitNewFolder();
                  }}
                >
                  <HomeioIcon name="folder-data" size={30} />
                  <input
                    autoFocus
                    aria-label="New folder name"
                    value={newFolderName}
                    onChange={(event) => setNewFolderName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.stopPropagation();
                        setNewFolderName(null);
                      }
                    }}
                    placeholder="Folder name"
                    className="h-9 min-w-0 flex-1 bg-transparent text-[15px] font-semibold outline-none placeholder:text-fg-3"
                  />
                  <button
                    type="submit"
                    disabled={createFolder.isPending}
                    className="h-9 rounded-full bg-accent-fill px-4 text-sm font-extrabold text-white disabled:opacity-60"
                  >
                    Create
                  </button>
                </form>
              ) : null}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setNewFolderName("")}
            disabled={newFolderName !== null}
            className="h-11 rounded-full px-5 text-[15px] font-bold whitespace-nowrap transition-colors hover:bg-hover disabled:opacity-50"
          >
            New folder
          </button>
          <span className="min-w-0 flex-1 truncate text-right text-[13px] font-semibold text-fg-2" title={destinationLabel}>
            To {destinationLabel}
          </span>
          <button
            type="button"
            onClick={onCancel}
            className="h-11 rounded-full bg-surface-2 px-5 text-[15px] font-bold whitespace-nowrap transition-colors hover:bg-surface-3"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onConfirm(operation, toFilePath(destination))}
            className="h-11 rounded-full bg-accent-fill px-5 text-[15px] font-extrabold whitespace-nowrap text-white transition-[filter] hover:brightness-110"
          >
            {verb} here
          </button>
        </div>
      </section>
    </div>
  );
}
