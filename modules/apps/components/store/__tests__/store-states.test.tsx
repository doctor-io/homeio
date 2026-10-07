/* @vitest-environment jsdom */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { StoreCatalogSource } from "@/lib/shared/contracts/apps";
import { CatalogOffline, isCatalogOffline } from "@/modules/apps/components/store/store-states";

const source = (extra: Partial<StoreCatalogSource>): StoreCatalogSource => ({
  id: "s",
  name: "Homeio",
  url: "https://example.com",
  kind: "remote",
  enabled: true,
  status: "error",
  sourcePath: "/tmp",
  suppressedAppIds: [],
  addedAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-07T14:31:00Z",
  lastSyncedAt: null,
  lastError: "getaddrinfo ENOTFOUND github.com",
  ...extra,
});

describe("App Store offline", () => {
  it("counts as offline only when every enabled source failed and nothing is cached", () => {
    expect(isCatalogOffline([source({}), source({ enabled: false, status: "ready" })], 0)).toBe(true);
    expect(isCatalogOffline([source({}), source({ status: "ready" })], 0)).toBe(false);
    expect(isCatalogOffline([source({})], 12)).toBe(false);
  });

  it("says what failed, keeps the installed apps in view, and tries again", () => {
    const onRetry = vi.fn();
    render(
      <CatalogOffline
        sources={[source({}), source({ id: "t" })]}
        installed={[{ id: "jellyfin", name: "Jellyfin", logoUrl: null } as never]}
        serverName="homeio"
        retrying={false}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByRole("heading", { name: "Can’t reach the app catalogue" })).toBeTruthy();
    expect(screen.getByText(/has not reached its 2 app sources/)).toBeTruthy();
    expect(screen.getByText("No internet from homeio")).toBeTruthy();
    expect(screen.getByText("Jellyfin")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalled();
  });
});
