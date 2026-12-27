"use client";

import { subscribeToSystemStream } from "@/lib/desktop/system-stream";
import type { NotificationRecord, NotificationSseEvent } from "@/lib/shared/contracts/notifications";
import { MCP_APPROVALS_QUERY_KEY } from "@/modules/system/hooks/useMcpApprovals";
import { usePowerActionActive } from "@/modules/system/hooks/usePowerActionActive";
import { queryKeys } from "@/lib/shared/query-keys";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

async function fetchNotifications(): Promise<NotificationRecord[]> {
  const res = await fetch("/api/v1/notifications");
  if (!res.ok) throw new Error("Failed to fetch notifications");
  const data = await res.json() as { notifications: NotificationRecord[] };
  return data.notifications;
}

function sortByNewest(records: NotificationRecord[]) {
  return [...records].sort(
    (left, right) =>
      new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime(),
  );
}

export function useNotifications() {
  const queryClient = useQueryClient();
  const isPowerActionActive = usePowerActionActive();

  const { data: notifications = [] } = useQuery({
    queryKey: queryKeys.notifications,
    queryFn: fetchNotifications,
    staleTime: 30_000,
  });

  useEffect(() => {
    if (isPowerActionActive) return;

    const refreshHistory = () => void queryClient.invalidateQueries({ queryKey: queryKeys.notificationHistory });

    const handleCreated = (event: MessageEvent) => {
      try {
        const payload = JSON.parse(event.data) as NotificationSseEvent;
        if (payload.type !== "notification.created") return;
        refreshHistory();
        queryClient.setQueryData<NotificationRecord[]>(queryKeys.notifications, (prev = []) => {
          const next = [payload.notification, ...prev.filter((n) => n.id !== payload.notification.id)];
          // Sort rather than assume the event that just arrived is the newest:
          // several producers emit these, and delivery order does not have to
          // match createdAt. Trim only once the order is right.
          return sortByNewest(next).slice(0, 50);
        });
      } catch {
        // ignore parse errors
      }
    };

    const handleReadAll = () => {
      refreshHistory();
      queryClient.setQueryData<NotificationRecord[]>(queryKeys.notifications, (prev = []) =>
        prev.map((n) => ({ ...n, read: true })),
      );
    };

    const handleCleared = () => {
      queryClient.setQueryData(queryKeys.notificationHistory, []);
      refreshHistory();
      queryClient.setQueryData<NotificationRecord[]>(queryKeys.notifications, []);
    };

    const handleApprovals = (event: MessageEvent) => {
      try {
        const payload = JSON.parse(event.data) as NotificationSseEvent;
        if (payload.type === "mcp.approvals") queryClient.setQueryData(MCP_APPROVALS_QUERY_KEY, payload.pending);
      } catch {
        // ignore parse errors
      }
    };

    return subscribeToSystemStream(
      {
        "notification.created": handleCreated,
        "mcp.approvals": handleApprovals,
        "notification.read-all": handleReadAll,
        "notification.cleared": handleCleared,
      },
      () => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
        refreshHistory();
        void queryClient.invalidateQueries({ queryKey: MCP_APPROVALS_QUERY_KEY });
      },
    );
  }, [isPowerActionActive, queryClient]);

  const markAllReadMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/v1/notifications/read-all", { method: "POST" });
      if (!res.ok) throw new Error("Failed to mark notifications read");
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.notificationHistory });
      queryClient.setQueryData<NotificationRecord[]>(queryKeys.notifications, (prev = []) =>
        prev.map((n) => ({ ...n, read: true })),
      );
    },
  });

  const clearAllMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/v1/notifications", { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to clear notifications");
    },
    onSuccess: () => {
      queryClient.setQueryData(queryKeys.notificationHistory, []);
      void queryClient.invalidateQueries({ queryKey: queryKeys.notificationHistory });
      queryClient.setQueryData<NotificationRecord[]>(queryKeys.notifications, []);
    },
  });

  const unreadCount = notifications.filter((n) => !n.read).length;

  return {
    notifications,
    unreadCount,
    markAllRead: markAllReadMutation.mutate,
    clearAll: clearAllMutation.mutate,
  };
}

/** Do not disturb: kept on the server, so the phone stops hearing too. */
export function useDoNotDisturb() {
  const queryClient = useQueryClient();
  const { data: enabled = false } = useQuery({
    queryKey: queryKeys.doNotDisturb,
    queryFn: async () => {
      const res = await fetch("/api/v1/notifications/do-not-disturb");
      if (!res.ok) throw new Error("Failed to read do not disturb");
      return ((await res.json()) as { enabled: boolean }).enabled;
    },
    staleTime: 60_000,
  });
  const mutation = useMutation({
    mutationFn: async (next: boolean) => {
      const res = await fetch("/api/v1/notifications/do-not-disturb", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      if (!res.ok) throw new Error("Failed to change do not disturb");
    },
    onMutate: (next) => queryClient.setQueryData(queryKeys.doNotDisturb, next),
    onError: (_error, next) => queryClient.setQueryData(queryKeys.doNotDisturb, !next),
  });
  return { enabled, setEnabled: mutation.mutate };
}

/** The full retained history is fetched only when the user opens it. */
export function useNotificationHistory(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.notificationHistory,
    enabled,
    queryFn: async (): Promise<NotificationRecord[]> => {
      const response = await fetch("/api/v1/notifications/history", { cache: "no-store" });
      if (!response.ok) throw new Error("Failed to fetch notification history");
      return ((await response.json()) as { notifications: NotificationRecord[] }).notifications;
    },
    staleTime: 30_000,
    refetchInterval: enabled ? 30_000 : false,
  });
}
