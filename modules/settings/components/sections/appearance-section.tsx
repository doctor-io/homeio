"use client";

import { wallpaperThumbSrc, type AccentColorOption, type AppearanceSettings, type DesktopTheme, type WallpaperOption } from "@/lib/desktop/appearance";
import { Plus } from "@/components/icons/platform-icons";
import { useCustomWallpapers } from "@/hooks/useCustomWallpapers";
import { cn } from "@/lib/utils";
import { Card, CardGrid, Row, RowSwitch } from "@/modules/settings/components/settings-parts";
import { useRef } from "react";
import { toast } from "sonner";

const THEMES: { value: DesktopTheme; label: string; src: string; card: string }[] = [
  { value: "light", label: "Light", src: "/images/wallpaper-light.jpg", card: "rgba(255, 255, 255, 0.86)" },
  { value: "dark", label: "Dark", src: "/images/wallpaper-dark.jpg", card: "rgba(28, 29, 35, 0.9)" },
  { value: "system", label: "Automatic", src: "/images/wallpaper-light.jpg", card: "rgba(120, 124, 135, 0.8)" },
];

const SELECTED = "outline-3 outline-offset-2 outline-accent-fill";

/** A miniature desktop: widgets, a window and the two taskbar islands. */
function ThemePreview({ src, card }: { src: string; card: string }) {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={wallpaperThumbSrc(src)} alt="" decoding="async" className="block size-full object-cover" />
      <span className="absolute top-2.5 left-2.5 h-[66px] w-[62px] rounded-[10px]" style={{ background: card }} />
      <span className="absolute top-2.5 right-2.5 h-10 w-[34px] rounded-lg" style={{ background: card }} />
      <span className="absolute bottom-2 left-1/2 h-3.5 w-[84px] -translate-x-1/2 rounded-[7px]" style={{ background: card }} />
      <span className="absolute right-2 bottom-2 h-3.5 w-[30px] rounded-[7px]" style={{ background: card }} />
    </>
  );
}

export function AppearanceSection({
  appearance,
  wallpaperOptions,
  accentOptions,
  onAppearanceChange,
}: {
  appearance: AppearanceSettings;
  wallpaperOptions: WallpaperOption[];
  accentOptions: AccentColorOption[];
  onAppearanceChange: (patch: Partial<AppearanceSettings>) => void;
}) {
  // Photos uploaded here or from the desktop's right-click menu, newest first.
  const custom = useCustomWallpapers();
  const fileRef = useRef<HTMLInputElement>(null);
  async function upload(file: File) {
    try {
      onAppearanceChange({ wallpaper: await custom.upload.mutateAsync(file) });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn’t use that photo");
    }
  }
  const uploaded: WallpaperOption[] = custom.wallpapers.map((src, index, all) => ({
    id: src,
    name: `Your photo ${all.length - index}`,
    src,
  }));
  return (
    <CardGrid>
      <Card title="Theme" wide>
        <div role="radiogroup" aria-label="Theme" className="grid grid-cols-1 gap-3.5 pt-0.5 pb-2.5 @2xl/settings:grid-cols-3">
          {THEMES.map((theme) => {
            const checked = appearance.theme === theme.value;
            return (
              <button
                key={theme.value}
                type="button"
                role="radio"
                aria-checked={checked}
                onClick={() => onAppearanceChange({ theme: theme.value })}
                className="flex flex-col gap-2.5 text-left"
              >
                <span className={cn("relative block h-[118px] overflow-hidden rounded-2xl", checked && SELECTED)}>
                  <ThemePreview src={theme.src} card={theme.card} />
                </span>
                <span className={cn("text-[15px]", checked ? "font-extrabold" : "font-semibold")}>{theme.label}</span>
              </button>
            );
          })}
        </div>
      </Card>

      <Card title="Wallpaper and colour" wide>
        <div className="flex flex-wrap gap-x-7 gap-y-4 pt-0.5 pb-2.5">
          <div className="flex min-w-0 flex-1 flex-col gap-2.5">
            <span className="text-[13px] font-bold text-fg-2">Wallpaper</span>
            <div className="-m-1 flex flex-wrap gap-2.5 p-1">
              {[...uploaded, ...wallpaperOptions].map((wallpaper) => {
                const pressed = appearance.wallpaper === wallpaper.src;
                return (
                  <button
                    key={wallpaper.id}
                    type="button"
                    aria-label={wallpaper.name}
                    aria-pressed={pressed}
                    // The desktop waits for the image before it fades, so
                    // warming it on hover makes the click feel instant.
                    onMouseEnter={() => {
                      const warm = new Image();
                      warm.decoding = "async";
                      warm.src = wallpaper.src;
                    }}
                    onClick={() => onAppearanceChange({ wallpaper: wallpaper.src })}
                    className={cn("h-[60px] w-[92px] shrink-0 overflow-hidden rounded-xl", pressed && SELECTED)}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={wallpaperThumbSrc(wallpaper.src)} alt="" loading="lazy" decoding="async" className="block size-full object-cover" />
                  </button>
                );
              })}
              <button
                type="button"
                aria-label="Your own photo"
                title="Your own photo: JPEG, PNG, WebP or AVIF up to 10 MB"
                disabled={custom.upload.isPending}
                onClick={() => fileRef.current?.click()}
                className="flex h-[60px] w-[92px] shrink-0 items-center justify-center rounded-xl border-2 border-dashed border-line-strong text-link disabled:opacity-60"
              >
                {custom.upload.isPending ? <span className="text-[12px] font-bold">Uploading…</span> : <Plus className="size-[22px]" strokeWidth={2.4} />}
              </button>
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
            </div>
          </div>
          <div className="flex flex-col gap-2.5">
            <span className="text-[13px] font-bold text-fg-2">Accent colour</span>
            <div role="radiogroup" aria-label="Accent colour" className="flex h-[60px] items-center gap-2.5 px-1">
              {accentOptions.map((accent) => {
                const checked = appearance.accentColor === accent.value;
                return (
                  <button
                    key={accent.name}
                    type="button"
                    role="radio"
                    aria-label={accent.name}
                    aria-checked={checked}
                    onClick={() => onAppearanceChange({ accentColor: accent.value })}
                    className={cn("size-8 shrink-0 rounded-full", checked && "outline-3 outline-offset-3 outline-accent-fill")}
                    style={{ background: accent.value }}
                  />
                );
              })}
            </div>
          </div>
        </div>
      </Card>

      <Card title="Taskbar and desktop" wide>
        <Row icon="monitor" label="Widgets on the desktop" hint="Storage, system, apps, backup and network">
          <RowSwitch
            label="Widgets on the desktop"
            checked={appearance.widgetsEnabled}
            onChange={(widgetsEnabled) => onAppearanceChange({ widgetsEnabled })}
          />
        </Row>
        <Row icon="apps" label="Apps on the desktop" hint="Your installed apps as icons, like a tablet. Replaces the Apps widget">
          <RowSwitch
            label="Apps on the desktop"
            checked={appearance.desktopAppsEnabled}
            onChange={(desktopAppsEnabled) => onAppearanceChange({ desktopAppsEnabled })}
          />
        </Row>
        <Row icon="appearance" label="Reduce transparency and motion" hint="Solid surfaces, no animations">
          <RowSwitch
            label="Reduce transparency and motion"
            checked={!appearance.animationsEnabled}
            onChange={(reduce) => onAppearanceChange({ animationsEnabled: !reduce })}
          />
        </Row>
      </Card>
    </CardGrid>
  );
}
