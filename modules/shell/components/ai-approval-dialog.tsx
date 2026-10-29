"use client";

import { AppTile, HomeioIcon } from "@/components/icons/homeio-icon";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Notice, PRIMARY_BUTTON, SECONDARY_BUTTON, errorText } from "@/modules/settings/components/settings-parts";
import { TINTS, useMcpOverview } from "@/modules/settings/components/sections/ai-assistants-dialog";
import type { McpApproval } from "@/lib/shared/contracts/mcp";
import { useDecideMcpApproval, useMcpApprovals } from "@/modules/system/hooks/useMcpApprovals";
import { useEffect, useState } from "react";

// "An assistant wants to …" from the AI assistants boards: shown on the
// desktop while a "Read and act" key waits for the owner. Nothing happens
// unless they allow it; it expires on its own after two minutes.

function asked(seconds: number) {
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds} seconds ago`;
  const minutes = Math.floor(seconds / 60);
  return minutes === 1 ? "a minute ago" : `${minutes} minutes ago`;
}

export function AiApprovalDialog() {
  const approval = useMcpApprovals().data?.[0];
  return approval ? <ApprovalDialog key={approval.id} approval={approval} /> : null;
}

function ApprovalDialog({ approval }: { approval: McpApproval }) {
  const decide = useDecideMcpApproval();
  // The key's colour, the same as its row in Settings › AI assistants.
  const keys = useMcpOverview().data?.keys;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.ceil((new Date(approval.expiresAt).getTime() - now) / 1000));
  const since = Math.max(0, Math.floor((now - new Date(approval.requestedAt).getTime()) / 1000));
  const keyAt = keys?.findIndex((key) => key.id === approval.keyId) ?? -1;
  const tint = TINTS[Math.max(0, keyAt) % TINTS.length];
  const letter = approval.keyName.trim().charAt(0).toUpperCase() || "A";
  const answer = (allow: boolean) => decide.mutate({ id: approval.id, allow });

  return (
    <AlertDialog open>
      <AlertDialogContent
        className="gap-[18px] p-7 pb-6 font-sans sm:max-w-[560px]"
        onEscapeKeyDown={(event) => event.preventDefault()}
      >
        <div className="flex items-center gap-3.5">
          <span className="relative size-14 shrink-0">
            {approval.appId ? (
              <AppTile src={approval.logoUrl} size={56} fallback={<HomeioIcon name="apps" size={38} />} />
            ) : (
              <HomeioIcon name="category-ai" size={56} />
            )}
            <span
              className="absolute -right-1.5 -bottom-1.5 flex size-[26px] items-center justify-center rounded-[9px] border-2 border-surface text-xs font-extrabold text-white"
              style={{ background: tint }}
            >
              {letter}
            </span>
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <AlertDialogTitle className="text-2xl leading-[1.15] font-extrabold tracking-[-0.02em]">
              {approval.keyName} wants to {approval.title}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-sm font-semibold text-fg-2">
              An AI assistant asked {asked(since)}. Nothing happens unless you allow it.
            </AlertDialogDescription>
          </div>
        </div>
        <div className="flex flex-col gap-1.5 rounded-[18px] bg-bg px-4 py-3.5">
          <span className="text-[13px] font-extrabold text-fg-2">Why, in its words</span>
          <span className="text-[15px] font-semibold break-words">{approval.reason}</span>
        </div>
        <div className="flex items-center gap-3">
          <HomeioIcon name="auto-heal" size={36} />
          <span className="flex flex-col gap-0.5">
            <span className="text-[15px] font-extrabold">What happens</span>
            <span className="text-[13px] font-semibold text-fg-2">{approval.happens}</span>
          </span>
        </div>
        {decide.error ? <Notice tone="bad">{errorText(decide.error)}</Notice> : null}
        <div className="flex items-center gap-2.5">
          <span className="flex-1 text-[13px] font-semibold text-fg-2">
            Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} if you do nothing
          </span>
          <button type="button" className={SECONDARY_BUTTON} disabled={decide.isPending} onClick={() => answer(false)}>
            Deny
          </button>
          <button type="button" className={PRIMARY_BUTTON} disabled={decide.isPending} onClick={() => answer(true)}>
            {decide.isPending && decide.variables?.allow ? "Allowing…" : "Allow"}
          </button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
