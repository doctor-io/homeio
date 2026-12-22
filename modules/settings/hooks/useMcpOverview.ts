"use client";

import type { McpOverview } from "@/lib/shared/contracts/mcp";
import { throwIfElevationRequired } from "@/modules/auth/elevation/elevation-error";
import { useQuery } from "@tanstack/react-query";

// Apart from its dialog: the approval prompt on the desktop reads it too, and must not load Settings for it.
export const MCP_QUERY_KEY = ["settings", "mcp"] as const;

/** One colour per assistant, in the order of the list. */
export const TINTS = ["#D97757", "#1A66E0", "#16A34A", "#8B5CF6", "#E08A00"];

export async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const payload = await throwIfElevationRequired(response);
    throw new Error(payload.error ?? `Request failed (${response.status})`);
  }
  return ((await response.json()) as { data: T }).data;
}

export function useMcpOverview() {
  return useQuery({
    queryKey: MCP_QUERY_KEY,
    queryFn: async () => readJson<McpOverview>(await fetch("/api/v1/mcp", { cache: "no-store" })),
  });
}
