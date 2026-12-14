/* @vitest-environment jsdom */

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestSessionAction } from "@/lib/desktop/session-events";
import { useDesktopLock } from "@/modules/shell/hooks/useDesktopLock";
import { createTestQueryClient, createWrapper } from "@/test/query-client-wrapper";

const { replaceMock } = vi.hoisted(() => ({ replaceMock: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: replaceMock, refresh: vi.fn() }),
}));

describe("useDesktopLock", () => {
  beforeEach(() => {
    localStorage.clear();
    replaceMock.mockReset();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true }));
  });

  it("locks when Settings asks for it", () => {
    const onLock = vi.fn();
    const { result } = renderHook(() => useDesktopLock(false, onLock), { wrapper: createWrapper(createTestQueryClient()) });

    act(() => requestSessionAction("lock"));

    expect(result.current.isLocked).toBe(true);
    expect(onLock).toHaveBeenCalled();
  });

  it("signs out to a sign-in page that says so", async () => {
    renderHook(() => useDesktopLock(false, vi.fn()), { wrapper: createWrapper(createTestQueryClient()) });

    act(() => requestSessionAction("sign-out"));

    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith("/login?signedOut=1"));
    expect(fetch).toHaveBeenCalledWith("/api/auth/logout", { method: "POST" });
  });
});
