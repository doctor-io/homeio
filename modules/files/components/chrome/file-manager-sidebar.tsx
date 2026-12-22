"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { EjectIcon } from "@/components/icons/platform-icons";
import { cn } from "@/lib/utils";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { normalizePathForBackend, normalizePathForDisplay } from "@/modules/files/components/file-manager-presenters";
import { folderIconName } from "@/modules/files/components/content/file-manager-entry-views";
import { FavoriteRowMenu } from "@/modules/files/components/menus/file-manager-overlays";
import { useFavoriteFolders } from "@/modules/files/hooks/useFiles";
import { endFolderDrag, folderBeingDragged, FOLDER_DRAG_TYPE, startFolderDrag } from "@/modules/files/lib/favorite-drag";
import { FEATURE_FLAGS } from "@/lib/shared/feature-flags";
import { toast } from "sonner";
import { useEffect, useState, type ComponentProps, type DragEvent, type MouseEvent, type ReactNode } from "react";

// The places list from the canvas ("Browse", "Select several"): house icons,
// grouped by where the files live, and the data disk at the bottom.

export type FileManagerSidebarItem = {
  name: string;
  icon: ReactNode;
  path: string[];
};

export type RemovableSidebarItem = Omit<FileManagerSidebarItem, "path"> & {
  /** Null when it isn't mounted, or is mounted where Files can't go. */
  path: string[] | null;
  driveId: string;
  isMounted: boolean;
  mountpoint: string | null;
};

export type CloudSidebarItem = FileManagerSidebarItem & { accountEmail: string };

export type StorageGauge = {
  percent: number;
  /** "318 GB free of 476 GB", or null while unknown. */
  text: string | null;
  freeBytes: number | null;
  totalBytes: number | null;
};

type SidebarProps = {
  /** Whether the user opened the places list while the panel is narrow. */
  sidebarOpen?: boolean;
  currentPath: string[];
  isTrashView: boolean;
  locationItems: FileManagerSidebarItem[];
  cloudItems: CloudSidebarItem[];
  removableItems: RemovableSidebarItem[];
  storage: StorageGauge;
  /** Items in the Trash, live; hidden while unknown or zero. */
  trashItemCount?: number;
  onNavigateToPath: (path: string[]) => void;
  onOpenNetworkDialog: () => void;
  onOpenGoogleDriveDialog: () => void;
  onMountDrive: (driveId: string) => void;
  onEjectDrive: (driveId: string) => void;
};

function isPathActive(itemPath: string[], currentPath: string[]): boolean {
  return JSON.stringify(normalizePathForBackend(itemPath)) === JSON.stringify(currentPath);
}

/** A place icon by name. */
export function placeIcon(name: HomeioIconName) {
  return <HomeioIcon name={name} size={28} lift />;
}

function GroupTitle({ children }: { children: ReactNode }) {
  return <span className="px-3.5 pt-3 pb-1 text-[13px] font-bold text-fg-2">{children}</span>;
}

function PlaceRow({
  active,
  dimmed,
  icon,
  label,
  meta,
  onClick,
  className,
  ...buttonProps
}: {
  active?: boolean;
  dimmed?: boolean;
  icon: ReactNode;
  label: string;
  meta?: ReactNode;
  onClick: () => void;
} & Omit<ComponentProps<"button">, "children" | "onClick">) {
  return (
    <button
      type="button"
      {...buttonProps}
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex h-[46px] w-full shrink-0 items-center gap-3 rounded-[23px] px-3.5 text-left text-[15px] transition-colors",
        active
          ? "bg-accent-soft font-extrabold text-accent-ink"
          : "font-semibold text-fg hover:bg-hover",
        dimmed && !active && "text-fg-3",
        className,
      )}
    >
      <span className={cn("flex size-7 shrink-0 items-center justify-center", dimmed && "opacity-60")}>{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {meta}
    </button>
  );
}

function DiskCard({ storage }: { storage: StorageGauge }) {
  const tone =
    storage.percent >= 90 ? "bg-danger-fill" : storage.percent >= 80 ? "bg-warn" : "bg-accent-fill";
  return (
    <div
      aria-label={storage.text ? `Data disk, ${storage.text}` : "Data disk"}
      className="flex shrink-0 flex-col gap-2 rounded-[18px] bg-surface px-3.5 py-3 shadow-[var(--shadow-hairline)]"
    >
      <span className="flex items-center gap-2.5 text-sm font-extrabold whitespace-nowrap">
        <HomeioIcon name="data-disk" size={26} />
        Data disk
      </span>
      <span
        role="progressbar"
        aria-label="Used space"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(storage.percent)}
        className="block h-2 overflow-hidden rounded-full bg-surface-3"
      >
        <span
          className={cn("block h-2 rounded-full transition-[width] duration-300", tone)}
          style={{ width: `${storage.percent}%` }}
        />
      </span>
      <span className={cn("text-[12.5px] font-bold", storage.percent >= 90 ? "text-danger-ink" : "text-fg-2")}>
        {storage.text ?? "Reading the disk…"}
      </span>
    </div>
  );
}

export function FileManagerSidebar({
  sidebarOpen = false,
  currentPath,
  isTrashView,
  locationItems,
  cloudItems,
  removableItems,
  storage,
  trashItemCount,
  onNavigateToPath,
  onOpenNetworkDialog,
  onOpenGoogleDriveDialog,
  onMountDrive,
  onEjectDrive,
}: SidebarProps) {
  const currentUserQuery = useCurrentUser();
  const isDemoMode = currentUserQuery.data?.isDemoMode ?? false;
  const favorites = useFavoriteFolders();
  const [menu, setMenu] = useState<{ path: string; x: number; y: number } | null>(null);
  // Where a dragged folder would land: before `before`, or last when null.
  const [drop, setDrop] = useState<{ path: string; before: string | null } | null>(null);
  const openPath = currentPath.join("/");

  useEffect(() => {
    if (!menu) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      if (event.target instanceof Element && event.target.closest('[role="menu"]')) return;
      setMenu(null);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
    };
  }, [menu]);

  function dragOver(event: DragEvent, before: string | null) {
    const dragged = folderBeingDragged(event);
    if (!dragged) return;
    event.preventDefault();
    // A favorite dropped on its own row stays where it is: just before the row after it.
    if (before === dragged) before = favorites.paths[favorites.paths.indexOf(dragged) + 1] ?? null;
    event.dataTransfer.dropEffect = favorites.has(dragged) ? "move" : "copy";
    if (drop?.path !== dragged || drop.before !== before) setDrop({ path: dragged, before });
  }

  function dropFolder(event: DragEvent) {
    const dragged = event.dataTransfer.getData(FOLDER_DRAG_TYPE);
    if (!dragged || !drop) return;
    event.preventDefault();
    favorites.place([dragged], drop.before);
    setDrop(null);
    endFolderDrag();
  }

  function openMenu(event: MouseEvent<HTMLButtonElement>, pathValue: string) {
    event.preventDefault();
    event.stopPropagation();
    // Menus are placed in the window, the sidebar's positioned ancestor.
    const parent = event.currentTarget.offsetParent?.getBoundingClientRect();
    if (!parent) return;
    setMenu({ path: pathValue, x: event.clientX - parent.left, y: event.clientY - parent.top });
  }

  return (
    <nav
      aria-label="Places"
      className={cn(
        "min-h-0 flex-col gap-3 pt-1",
        // Narrow: only here when asked for, and then it takes the panel.
        sidebarOpen ? "flex w-full" : "hidden",
        // Wide: always a fixed column beside the files.
        "@2xl/files:flex @2xl/files:w-[220px] @2xl/files:shrink-0",
      )}
    >
      {/* The fade over the bottom padding shows a cut-off list scrolls, instead of a row sliced by the disk card. */}
      <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1 pb-5 [mask-image:linear-gradient(to_bottom,black_calc(100%-20px),transparent)]">
      <GroupTitle>Favorites</GroupTitle>
      <div
        className="flex flex-col gap-0.5"
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node)) setDrop(null);
        }}
        onDrop={dropFolder}
      >
        <PlaceRow
          active={currentPath.length === 0}
          icon={placeIcon("folder-data")}
          label="Data"
          onClick={() => onNavigateToPath([])}
          onDragOver={(event) => dragOver(event, favorites.paths[0] ?? null)}
        />
        {favorites.paths.map((pathValue, index) => (
          <div key={pathValue} className="flex flex-col gap-0.5">
            {drop?.before === pathValue ? <DropMark pathValue={drop.path} /> : null}
            <PlaceRow
              active={openPath === pathValue}
              icon={placeIcon(folderIconName(pathValue))}
              label={favoriteLabel(pathValue)}
              // A favorite deeper in Data shows where it is on hover.
              title={pathValue.includes("/") ? pathValue : undefined}
              draggable
              className={cn(drop?.path === pathValue && "opacity-45")}
              onClick={() => onNavigateToPath(pathValue.split("/"))}
              onContextMenu={(event) => openMenu(event, pathValue)}
              onDragStart={(event) => startFolderDrag(event, pathValue)}
              onDragEnd={() => {
                endFolderDrag();
                setDrop(null);
              }}
              onDragOver={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                const upperHalf = event.clientY < box.top + box.height / 2;
                dragOver(event, upperHalf ? pathValue : (favorites.paths[index + 1] ?? null));
              }}
            />
          </div>
        ))}
        {drop && drop.before === null ? <DropMark pathValue={drop.path} /> : null}
      </div>

      {removableItems.length > 0 ? (
        <>
          <GroupTitle>Devices</GroupTitle>
          {removableItems.map((item) => (
            <div key={item.driveId} className="flex items-center gap-1">
              <PlaceRow
                active={Boolean(item.path?.length) && isPathActive(item.path ?? [], currentPath)}
                dimmed={!item.isMounted}
                icon={placeIcon("usb-drive")}
                label={item.name}
                meta={item.isMounted ? null : <span className="text-xs font-bold text-fg-3">Mount</span>}
                onClick={() => {
                  if (item.path) onNavigateToPath(item.path);
                  else if (item.isMounted) toast.info(`${item.name} is mounted at ${item.mountpoint}, outside Files.`);
                  else onMountDrive(item.driveId);
                }}
              />
              {item.isMounted ? (
                <button
                  type="button"
                  onClick={() => onEjectDrive(item.driveId)}
                  aria-label={`Eject ${item.name}`}
                  title="Eject"
                  className="flex size-9 shrink-0 items-center justify-center rounded-full text-fg-2 transition-colors hover:bg-hover hover:text-fg"
                >
                  <EjectIcon className="size-4" />
                </button>
              ) : null}
            </div>
          ))}
        </>
      ) : null}

      {!isDemoMode ? (
        <>
          <GroupTitle>Network</GroupTitle>
          {locationItems.map((item) => (
            <PlaceRow
              key={item.name}
              active={isPathActive(item.path, currentPath)}
              icon={placeIcon("nas")}
              label={item.name}
              onClick={() => onNavigateToPath(item.path)}
            />
          ))}
          <PlaceRow dimmed icon={placeIcon("add-share")} label="Add a share" onClick={onOpenNetworkDialog} />
        </>
      ) : null}

      {FEATURE_FLAGS.GOOGLE_DRIVE && !isDemoMode ? (
        <>
          <GroupTitle>Cloud</GroupTitle>
          {cloudItems.map((item) => (
            <PlaceRow
              key={item.path.join("/")}
              active={isPathActive(item.path, currentPath)}
              icon={placeIcon("google-drive")}
              label={cloudItems.length === 1 ? "Google Drive" : item.name}
              onClick={() => onNavigateToPath(item.path)}
            />
          ))}
          {cloudItems.length === 0 ? (
            <PlaceRow dimmed icon={placeIcon("google-drive")} label="Add Google Drive" onClick={onOpenGoogleDriveDialog} />
          ) : null}
        </>
      ) : null}

      </div>
      <PlaceRow
        active={isTrashView}
        icon={placeIcon("trash")}
        label="Trash"
        meta={
          trashItemCount ? (
            <span
              className="text-xs font-bold text-fg-2 tabular-nums"
              aria-label={trashItemCount === 1 ? "1 item" : `${trashItemCount} items`}
            >
              {trashItemCount}
            </span>
          ) : null
        }
        onClick={() => onNavigateToPath(["Trash"])}
      />
      <DiskCard storage={storage} />
      {drop && !favorites.has(drop.path) ? (
        <div
          role="status"
          className="animate-homeio-in pointer-events-none absolute inset-x-0 bottom-6 z-[150] mx-auto w-max rounded-[22px] bg-inverse px-[18px] py-3 text-sm font-bold whitespace-nowrap text-inverse-ink shadow-[0_18px_44px_rgba(0,0,0,0.3)]"
        >
          Drop to add {favoriteLabel(drop.path)} to Favorites
        </div>
      ) : null}
      {menu ? (
        <FavoriteRowMenu
          name={favoriteLabel(menu.path)}
          x={menu.x}
          y={menu.y}
          onOpen={() => {
            onNavigateToPath(menu.path.split("/"));
            setMenu(null);
          }}
          onRemove={() => {
            favorites.remove([menu.path]);
            setMenu(null);
          }}
        />
      ) : null}
    </nav>
  );
}

/** A favorite reads as its folder's name; Download reads as Downloads. */
function favoriteLabel(pathValue: string) {
  return normalizePathForDisplay(pathValue.split("/")).at(-1) ?? pathValue;
}

/** Where a dragged folder will land: a blue line over a dashed copy of its row. */
function DropMark({ pathValue }: { pathValue: string }) {
  return (
    <div aria-hidden="true" className="flex flex-col gap-0.5">
      <span className="mx-3.5 h-[3px] rounded-full bg-accent-fill" />
      <span className="flex h-[46px] items-center gap-3 rounded-[23px] border-2 border-dashed border-accent-fill bg-accent-soft px-3 text-[15px] font-semibold text-accent-ink opacity-85">
        <span className="flex size-7 shrink-0 items-center justify-center">{placeIcon(folderIconName(pathValue))}</span>
        <span className="min-w-0 flex-1 truncate">{favoriteLabel(pathValue)}</span>
      </span>
    </div>
  );
}
