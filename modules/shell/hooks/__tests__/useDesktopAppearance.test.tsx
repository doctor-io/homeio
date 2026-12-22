/* @vitest-environment jsdom */

import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE_SETTINGS, resolveWallpaperSrc } from "@/lib/desktop/appearance";
import { extractWallpaperColor } from "@/lib/desktop/wallpaper-color";
import { useDesktopAppearance } from "@/modules/shell/hooks/useDesktopAppearance";
import { createTestQueryClient, createWrapper } from "@/test/query-client-wrapper";

vi.mock("@/lib/desktop/wallpaper-color", () => ({ extractWallpaperColor: vi.fn(async () => "red") }));
vi.mock("@/modules/shell/hooks/useAppearanceSettings", () => ({
  useAppearanceSettings: () => ({ data: DEFAULT_APPEARANCE_SETTINGS }),
}));

it("never asks for the light wallpaper on a dark desktop", async () => {
  vi.spyOn(window, "matchMedia").mockReturnValue({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as MediaQueryList);
  const shown = new Set<string>();

  const { result } = renderHook(
    () => {
      const desktop = useDesktopAppearance();
      if (desktop.isAppearanceLoaded) shown.add(resolveWallpaperSrc(desktop.appearance.wallpaper, desktop.resolvedTheme));
      return desktop;
    },
    { wrapper: createWrapper(createTestQueryClient()) },
  );

  await waitFor(() => expect(result.current.wallpaperAccentColor).toBe("red"));
  expect([...shown]).toEqual(["/images/wallpaper-dark.jpg"]);
  expect(extractWallpaperColor).toHaveBeenCalledWith("/images/thumbs/wallpaper-light.webp");
});
