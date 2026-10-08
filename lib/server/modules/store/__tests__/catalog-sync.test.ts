import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server/modules/store/catalog", () => ({
  refreshStoreCatalogSource: vi.fn(),
}));

import { refreshStoreCatalogSource } from "@/lib/server/modules/store/catalog";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("official store sync", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("refreshes the official source shortly after start, then every six hours", async () => {
    vi.mocked(refreshStoreCatalogSource).mockResolvedValue({} as never);
    const { startStoreCatalogSync } = await import("@/lib/server/modules/store/catalog-sync");

    startStoreCatalogSync();
    expect(refreshStoreCatalogSource).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(refreshStoreCatalogSource).toHaveBeenCalledTimes(1);
    expect(refreshStoreCatalogSource).toHaveBeenCalledWith("official-homeio");

    await vi.advanceTimersByTimeAsync(6 * HOUR);
    expect(refreshStoreCatalogSource).toHaveBeenCalledTimes(2);
  });

  it("starts only once however many times it is asked", async () => {
    vi.mocked(refreshStoreCatalogSource).mockResolvedValue({} as never);
    const { startStoreCatalogSync } = await import("@/lib/server/modules/store/catalog-sync");

    startStoreCatalogSync();
    startStoreCatalogSync();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);

    expect(refreshStoreCatalogSource).toHaveBeenCalledTimes(1);
  });

  it("keeps going after a failed refresh, such as when the server is offline", async () => {
    vi.mocked(refreshStoreCatalogSource)
      .mockRejectedValueOnce(new Error("Could not resolve host: github.com"))
      .mockResolvedValue({} as never);
    const { startStoreCatalogSync } = await import("@/lib/server/modules/store/catalog-sync");

    startStoreCatalogSync();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    await vi.advanceTimersByTimeAsync(6 * HOUR);

    expect(refreshStoreCatalogSource).toHaveBeenCalledTimes(2);
  });
});
