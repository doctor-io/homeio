"use client";

import type { Machine, MachineAction, MachineChanges, MachinesHost, NewMachine, UsbDevice } from "@/lib/shared/contracts/machines";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const body = (await response.json().catch(() => ({}))) as { data?: T; error?: string };
  if (!response.ok) throw new Error(body.error ?? "Machines could not be reached.");
  return body.data as T;
}

const send = (method: string, body?: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

/** Every 3 s, faster to show a download moving; the list also carries CPU and memory. */
export function useMachines() {
  return useQuery({
    queryKey: ["machines"],
    queryFn: () => json<{ host: MachinesHost; machines: Machine[] }>("/api/v1/machines"),
    refetchInterval: 3000,
  });
}

export function useUsbDevices(enabled: boolean) {
  return useQuery({ queryKey: ["machines", "usb"], queryFn: () => json<UsbDevice[]>("/api/v1/machines/usb"), enabled, refetchInterval: enabled ? 4000 : false });
}

export function useIsos(enabled: boolean) {
  return useQuery({ queryKey: ["machines", "isos"], queryFn: () => json<{ path: string; sizeGb: number }[]>("/api/v1/machines/isos"), enabled });
}

function useInvalidate() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ["machines"] });
}

export function useCreateMachine() {
  const onSuccess = useInvalidate();
  return useMutation({ mutationFn: (input: NewMachine) => json<Machine>("/api/v1/machines", send("POST", input)), onSuccess });
}

export function useChangeMachine() {
  const onSuccess = useInvalidate();
  return useMutation({ mutationFn: ({ id, ...changes }: MachineChanges & { id: string }) => json(`/api/v1/machines/${id}`, send("PATCH", changes)), onSuccess });
}

export function useMachineAction() {
  const onSuccess = useInvalidate();
  return useMutation({ mutationFn: ({ id, action }: { id: string; action: MachineAction }) => json(`/api/v1/machines/${id}/action`, send("POST", { action })), onSuccess });
}

export function useDeleteMachine() {
  const onSuccess = useInvalidate();
  return useMutation({ mutationFn: (id: string) => json(`/api/v1/machines/${id}`, { method: "DELETE" }), onSuccess });
}
