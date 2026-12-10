"use client";

import { useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { readLockState, writeLockState } from "@/lib/desktop/lock-state";
import { queryKeys } from "@/lib/shared/query-keys";

/**
 * The lock screen's state: kept in the browser so a reload stays locked, and on
 * the server so clearing the browser's storage cannot skip it.
 */
export function useDesktopLock(serverLocked: boolean | undefined, onLock: () => void) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [isLocked, setIsLocked] = useState(false);
  const [isHydrated, setIsHydrated] = useState(false);

  const setLockState = useCallback(
    (value: boolean) => {
      setIsLocked(value);
      if (value) onLock();
      if (value) void fetch("/api/auth/lock", { method: "POST" }).catch(() => undefined);
      if (typeof window !== "undefined") {
        writeLockState(window.localStorage, value);
      }
    },
    [onLock],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;

    setIsLocked(readLockState(window.localStorage));
    setIsHydrated(true);
  }, []);

  // A reload after the browser's storage was cleared: the server still says locked.
  useEffect(() => {
    if (serverLocked) setIsLocked(true);
  }, [serverLocked]);

  const logout = useCallback(async () => {
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
      });
    } finally {
      setLockState(false);
      router.replace("/login");
      router.refresh();
    }
  }, [router, setLockState]);

  const unlock = useCallback(
    async (password: string) => {
      const response = await fetch("/api/auth/unlock", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ password }),
      });

      if (!response.ok) {
        const json = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(json.error ?? "That password didn't work.");
      }
      // The cached user still says locked; refetch so it cannot lock the desktop again.
      void queryClient.invalidateQueries({ queryKey: queryKeys.currentUser });
      // The lock screen plays its hand-off animation, then calls onUnlocked.
    },
    [queryClient],
  );

  return { isLocked, isHydrated, setLockState, logout, unlock };
}
