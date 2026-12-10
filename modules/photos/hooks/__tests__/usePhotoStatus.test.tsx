/* @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { usePhotoStatus } from "@/modules/photos/hooks/usePhotos";

const status = (photos: number) => ({ photos, videos: 0, favorites: 0, scanning: true, done: photos, total: 12, lastScanAt: null });

describe("usePhotoStatus", () => {
  it("re-reads the photo lists when the scan adds photos, not on the first answer", async () => {
    const answers = [status(0), status(5)];
    window.fetch = vi.fn(async () => new Response(JSON.stringify({ data: answers.shift() ?? status(5) }))) as typeof fetch;
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

    const { result } = renderHook(() => usePhotoStatus(), { wrapper });
    await waitFor(() => expect(result.current.data?.photos).toBe(0));
    expect(invalidate).not.toHaveBeenCalled();

    await result.current.refetch();
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["photos", "list"] }));
  });
});
