"use client";

import type { UsbDrive } from "@/lib/shared/contracts/usb";
import { queryKeys } from "@/lib/shared/query-keys";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

async function fetchUsbDrives(): Promise<UsbDrive[]> {
  const res = await fetch("/api/v1/files/usb");
  if (!res.ok) return [];
  const data = await res.json() as { drives: UsbDrive[] };
  return data.drives;
}

async function driveAction(driveId: string, action: "mount" | "unmount" | "eject") {
  const res = await fetch(`/api/v1/files/usb/${driveId}/${action}`, { method: "POST" });
  if (res.ok) return;
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  throw new Error(body.error ?? `The drive didn’t ${action}.`);
}

export function useUsbDrives() {
  const queryClient = useQueryClient();

  const { data: drives = [] } = useQuery({
    queryKey: queryKeys.usbDrives,
    queryFn: fetchUsbDrives,
    staleTime: 10_000,
    refetchInterval: 15_000,
  });

  // Live updates come through the Files window's stream (useFolderWatch).

  const mountMutation = useMutation({
    mutationFn: async (driveId: string) => {
      await driveAction(driveId, "mount");
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.usbDrives }),
    onError: (error) => toast.error(error.message),
  });

  const unmountMutation = useMutation({
    mutationFn: async (driveId: string) => {
      await driveAction(driveId, "unmount");
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.usbDrives }),
    onError: (error) => toast.error(error.message),
  });

  const ejectMutation = useMutation({
    mutationFn: async (driveId: string) => {
      await driveAction(driveId, "eject");
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.usbDrives }),
    onError: (error) => toast.error(error.message),
  });

  return {
    drives,
    mount: mountMutation.mutate,
    unmount: unmountMutation.mutate,
    eject: ejectMutation.mutate,
    isMounting: mountMutation.isPending,
    isUnmounting: unmountMutation.isPending,
    isEjecting: ejectMutation.isPending,
  };
}
