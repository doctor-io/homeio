"use client";

import { Check, Image as ImageIcon, LayoutGrid, Link2, Plus, Settings2, X } from "@/components/icons/platform-icons";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useCustomWallpapers } from "@/hooks/useCustomWallpapers";
import { DEFAULT_APPEARANCE_SETTINGS, wallpaperThumbSrc, type WallpaperOption } from "@/lib/desktop/appearance";
import { cn } from "@/lib/utils";
import { type ReactNode, useRef } from "react";
import { toast } from "sonner";

function WallpaperTile({
  label,
  src,
  selected,
  onSelect,
  onRemove,
}: {
  label: string;
  src: string;
  selected: boolean;
  onSelect: () => void;
  onRemove?: () => void;
}) {
  return (
    <span className="relative flex min-w-0 flex-col gap-1.5">
      <button
        type="button"
        aria-label={label}
        aria-pressed={selected}
        onClick={onSelect}
        className={cn("block overflow-hidden rounded-[14px] outline-offset-2", selected && "outline-[3px] outline-accent-fill outline-solid")}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- small thumbnails, some served by the API */}
        <img src={wallpaperThumbSrc(src)} alt="" loading="lazy" decoding="async" className="block aspect-[16/10] w-full object-cover" />
      </button>
      {selected ? (
        <span aria-hidden="true" className="absolute top-1.5 left-1.5 flex size-6 items-center justify-center rounded-full bg-accent-fill text-white">
          <Check className="size-3" strokeWidth={3.2} />
        </span>
      ) : null}
      {onRemove ? (
        <button
          type="button"
          aria-label={`Remove ${label}`}
          onClick={onRemove}
          className="absolute top-1.5 right-1.5 flex size-6 items-center justify-center rounded-full bg-[rgba(17,19,24,0.6)] text-white hover:bg-[rgba(17,19,24,0.8)]"
        >
          <X className="size-[11px]" strokeWidth={3} />
        </button>
      ) : null}
      <span className="truncate px-0.5 text-[12.5px] font-bold">{label}</span>
    </span>
  );
}

/**
 * Right-click the bare desktop (the "Right-click the desktop: wallpaper"
 * board): change the wallpaper, upload one of your own, turn the widgets on
 * or off. Wraps the wallpaper layer, so windows and widgets keep their own
 * menus.
 */
export function DesktopMenu({
  children,
  wallpapers,
  current,
  widgetsEnabled,
  onSelectWallpaper,
  onToggleWidgets,
  onEditHome,
  onAddLink,
  onOpenSettings,
}: {
  children: ReactNode;
  wallpapers: WallpaperOption[];
  current: string;
  widgetsEnabled: boolean;
  onSelectWallpaper: (src: string) => void;
  onToggleWidgets: (enabled: boolean) => void;
  /** Absent when there is nothing on the desktop to arrange. */
  onEditHome?: () => void;
  /** Absent when apps are not shown on the desktop, where a link tile would not appear. */
  onAddLink?: () => void;
  onOpenSettings: (section: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const custom = useCustomWallpapers();

  async function upload(file: File) {
    try {
      onSelectWallpaper(await custom.upload.mutateAsync(file));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn’t use that photo");
    }
  }

  async function remove(src: string) {
    try {
      await custom.remove.mutateAsync(src);
      if (src === current) onSelectWallpaper(DEFAULT_APPEARANCE_SETTINGS.wallpaper);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn’t remove that wallpaper");
    }
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div className="absolute inset-0">{children}</div>
      </ContextMenuTrigger>
      <input
        ref={fileRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/avif"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void upload(file);
        }}
      />
      <ContextMenuContent aria-label="Desktop" className="w-[260px]">
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <ImageIcon /> Wallpaper
          </ContextMenuSubTrigger>
          <ContextMenuSubContent aria-label="Wallpaper" className="flex w-[520px] flex-col gap-3.5 p-[18px]">
            <div className="flex items-baseline justify-between">
              <h2 className="text-lg font-extrabold">Wallpaper</h2>
              <button type="button" className="text-[13px] font-extrabold text-link hover:underline" onClick={() => onOpenSettings("appearance")}>
                Theme and colour
              </button>
            </div>
            <div className="grid max-h-[372px] grid-cols-4 gap-2.5 overflow-y-auto p-1">
              {custom.wallpapers.map((src, index) => (
                <WallpaperTile
                  key={src}
                  label={`Your photo ${custom.wallpapers.length - index}`}
                  src={src}
                  selected={src === current}
                  onSelect={() => onSelectWallpaper(src)}
                  onRemove={() => void remove(src)}
                />
              ))}
              {wallpapers.map((wallpaper) => (
                <WallpaperTile
                  key={wallpaper.id}
                  label={wallpaper.name}
                  src={wallpaper.src}
                  selected={wallpaper.src === current}
                  onSelect={() => onSelectWallpaper(wallpaper.src)}
                />
              ))}
              <button
                type="button"
                disabled={custom.upload.isPending}
                onClick={() => fileRef.current?.click()}
                className="flex min-w-0 flex-col gap-1.5 text-left disabled:opacity-60"
              >
                <span className="flex aspect-[16/10] w-full items-center justify-center rounded-[14px] border-2 border-dashed border-line-strong text-link">
                  <Plus className="size-[22px]" strokeWidth={2.4} />
                </span>
                <span className="truncate px-0.5 text-[12.5px] font-bold">{custom.upload.isPending ? "Uploading…" : "Your own photo"}</span>
              </button>
            </div>
            <p className="text-[12.5px] font-semibold text-fg-2">JPEG, PNG, WebP or AVIF up to 10 MB. Kept on the server, so every browser gets it.</p>
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuCheckboxItem checked={widgetsEnabled} onCheckedChange={(checked) => onToggleWidgets(checked === true)}>
          Widgets on the desktop
        </ContextMenuCheckboxItem>
        {onEditHome ? (
          <ContextMenuItem onSelect={onEditHome}>
            <LayoutGrid /> Edit home screen
          </ContextMenuItem>
        ) : null}
        {onAddLink ? (
          <ContextMenuItem onSelect={onAddLink}>
            <Link2 /> Add a link…
          </ContextMenuItem>
        ) : null}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => onOpenSettings("appearance")}>
          <Settings2 /> Settings
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
