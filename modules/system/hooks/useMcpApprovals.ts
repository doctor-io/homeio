"use client";

import type { McpApproval } from "@/lib/shared/contracts/mcp";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

// What AI assistants are waiting for the owner to allow. Fetched once; after
// that the notifications stream sends the whole list on every change.

export const MCP_APPROVALS_QUERY_KEY = ["mcp", "approvals"] as const;

export function useMcpApprovals() {
  return useQuery({
    queryKey: MCP_APPROVALS_QUERY_KEY,
    queryFn: async () => {
      const response = await fetch("/api/v1/mcp/approvals", { cache: "no-store" });
      if (!response.ok) throw new Error(`Failed to read requests (${response.status})`);
      return ((await response.json()) as { data: McpApproval[] }).data;
    },
    staleTime: Infinity,
  });
}

export function useDecideMcpApproval() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, allow }: { id: string; allow: boolean }) => {
      const response = await fetch(`/api/v1/mcp/approvals/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ allow }),
      });
      const json = (await response.json().catch(() => null)) as { data?: { status: string; result?: string }; error?: string } | null;
      if (!response.ok) throw new Error(json?.error ?? `Request failed (${response.status})`);
      return json!.data!;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: MCP_APPROVALS_QUERY_KEY }),
  });
}
