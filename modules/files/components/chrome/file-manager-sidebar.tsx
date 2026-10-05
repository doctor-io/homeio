"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { EjectIcon, Star } from "@/components/icons/platform-icons";
import { cn } from "@/lib/utils";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { normalizePathForBackend } from "@/modules/files/components/file-manager-presenters";
import { FEATURE_FLAGS } from "@/lib/shared/feature-flags";
import type { ReactNode } from "react";

// The places list from the canvas ("Browse", "Select several"): house icons,
// grouped by where the files live, and the data disk at the bottom.

export type FileManagerSidebarItem = {
  name: string;
  icon: ReactNode;
  path: string[];
};

export type RemovableSidebarItem = FileManagerSidebarItem & {
  driveId: string;
  isMounted: boolean;
};

export type FileManagerSidebarSection = {
  title: string;
  items: FileManagerSidebarItem[];
};

export type CloudSidebarItem = FileManagerSidebarItem & { accountEmail: string };

export type StorageGauge = {
  percent: number;
  /** "318 GB free of 476 GB", or null while unknown. */
  text: string | null;
};

type SidebarProps = {
  /** Whether the user opened the places list while the panel is narrow. */
  sidebarOpen?: boolean;
  currentPath: string[];
  isSharedView: boolean;
  isTrashView: boolean;
  locationItems: FileManagerSidebarItem[];
  cloudItems: CloudSidebarItem[];
  removableItems: RemovableSidebarItem[];
  sidebarSections: FileManagerSidebarSection[];
  storage: StorageGauge;
  /** Items in the Trash, live; hidden while unknown or zero. */
  trashItemCount?: number;
  onNavigateToPath: (path: string[]) => void;
  onOpenNetworkDialog: () => void;
  onOpenGoogleDriveDialog: () => void;
  onOpenUsbDialog: () => void;
  onMountDrive: (driveId: string) => void;
  onEjectDrive: (driveId: string) => void;
};

function isPathActive(itemPath: string[], currentPath: string[]): boolean {
  return JSON.stringify(normalizePathForBackend(itemPath)) === JSON.stringify(currentPath);
}

/** A place icon by name, or a line glyph for places without one (Starred). */
export function placeIcon(name: HomeioIconName) {
  return <HomeioIcon name={name} size={28} lift />;
}

export function starredIcon() {
  return (
    <span className="flex size-7 items-center justify-center rounded-[9px] bg-warn-soft text-warn-ink">
      <Star className="size-4 fill-current" />
    </span>
  );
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
}: {
  active?: boolean;
  dimmed?: boolean;
  icon: ReactNode;
  label: string;
  meta?: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex h-[46px] w-full shrink-0 items-center gap-3 rounded-[23px] px-3.5 text-left text-[15px] transition-colors",
        active
          ? "bg-accent-soft font-extrabold text-accent-ink"
          : "font-semibold text-fg hover:bg-hover",
        dimmed && !active && "text-fg-3",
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
  isSharedView,
  isTrashView,
  locationItems,
  cloudItems,
  removableItems,
  sidebarSections,
  storage,
  trashItemCount,
  onNavigateToPath,
  onOpenNetworkDialog,
  onOpenGoogleDriveDialog,
  onOpenUsbDialog,
  onMountDrive,
  onEjectDrive,
}: SidebarProps) {
  const currentUserQuery = useCurrentUser();
  const isDemoMode = currentUserQuery.data?.isDemoMode ?? false;
  const places = sidebarSections.flatMap((section) => section.items);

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
      <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1">
      <GroupTitle>This server</GroupTitle>
      {places.map((item) => (
        <PlaceRow
          key={item.name}
          active={isPathActive(item.path, currentPath)}
          icon={item.icon}
          label={item.name}
          onClick={() => onNavigateToPath(item.path)}
        />
      ))}
      <PlaceRow
        active={isSharedView}
        icon={placeIcon("network")}
        label="Shared"
        onClick={() => onNavigateToPath(["Shared"])}
      />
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

      {removableItems.length > 0 ? (
        <>
          <GroupTitle>Devices</GroupTitle>
          {removableItems.map((item) => (
            <div key={item.driveId} className="flex items-center gap-1">
              <PlaceRow
                active={item.isMounted && isPathActive(item.path, currentPath)}
                dimmed={!item.isMounted}
                icon={placeIcon("usb-drive")}
                label={item.name}
                meta={item.isMounted ? null : <span className="text-xs font-bold text-fg-3">Mount</span>}
                onClick={() => (item.isMounted ? onNavigateToPath(item.path) : onMountDrive(item.driveId))}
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
          {!isDemoMode ? (
            <PlaceRow dimmed icon={placeIcon("usb-drive")} label="USB drives" onClick={onOpenUsbDialog} />
          ) : null}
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
          {removableItems.length === 0 ? (
            <PlaceRow dimmed icon={placeIcon("usb-drive")} label="USB drives" onClick={onOpenUsbDialog} />
          ) : null}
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
              label={item.name}
              onClick={() => onNavigateToPath(item.path)}
            />
          ))}
          <PlaceRow dimmed icon={placeIcon("google-drive")} label="Add Google Drive" onClick={onOpenGoogleDriveDialog} />
        </>
      ) : null}

      </div>
      <DiskCard storage={storage} />
    </nav>
  );
}
