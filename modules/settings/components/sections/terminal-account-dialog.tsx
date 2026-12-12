"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { TerminalAccountState } from "@/lib/shared/contracts/terminal";
import { cn } from "@/lib/utils";
import { apiJson } from "@/modules/settings/components/sections/settings-api";
import { FIELD, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/modules/settings/components/settings-parts";
import { type FormEvent, useState } from "react";

const DANGER_BUTTON =
  "h-11 shrink-0 rounded-full bg-danger-fill px-[22px] text-[15px] font-extrabold whitespace-nowrap text-white hover:brightness-110 disabled:opacity-50";

/**
 * Settings › Advanced › Terminal account (#103): pick the Linux account the
 * Terminal opens as. Moving it to root asks for the password, and the 2FA code
 * when 2FA is on, every time; any other account needs nothing.
 */
export function TerminalAccountDialog({
  state,
  onOpenChange,
  onSaved,
}: {
  state: TerminalAccountState;
  onOpenChange: (open: boolean) => void;
  onSaved: (next: TerminalAccountState) => void;
}) {
  const [picked, setPicked] = useState(state.account);
  const [confirming, setConfirming] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toRoot = state.accounts.some((entry) => entry.name === picked && entry.root);

  async function save(proof?: { password: string; code: string }) {
    setBusy(true);
    setError(null);
    try {
      const next = await apiJson<TerminalAccountState>("/api/v1/settings/terminal", {
        method: "PUT",
        body: { account: picked, ...proof },
      });
      onSaved(next);
      onOpenChange(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The account wasn’t changed.");
    } finally {
      setBusy(false);
    }
  }

  function submitChoice(event: FormEvent) {
    event.preventDefault();
    if (picked === state.account) return onOpenChange(false);
    if (toRoot) {
      setError(null);
      setConfirming(true);
      return;
    }
    void save();
  }

  function submitProof(event: FormEvent) {
    event.preventDefault();
    void save({ password, code });
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[560px]">
        {confirming ? (
          <form onSubmit={submitProof} className="flex flex-col gap-[18px]">
            <DialogHeader className="items-center text-center">
              <HomeioIcon name="secret-key" size={64} />
              <DialogTitle>Confirm it’s you</DialogTitle>
              <DialogDescription>As root, every command in the Terminal can change or delete anything on the server.</DialogDescription>
            </DialogHeader>
            <div className="flex items-center gap-3 rounded-[18px] bg-surface-2 px-3.5 py-3">
              <HomeioIcon name="terminal-tool" size={40} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-[15px] font-extrabold">Terminal account: {picked}</span>
                <span className="text-[13px] font-semibold text-fg-2">Instead of {state.account}</span>
              </span>
              <span className="inline-flex h-7 items-center rounded-full bg-warn-soft px-2.5 text-xs font-extrabold text-warn-ink">Full control</span>
            </div>
            <label className="flex flex-col gap-2 text-sm font-bold">
              Password
              <input
                autoFocus
                type="password"
                autoComplete="current-password"
                className={FIELD}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            {state.needsCode ? (
              <label className="flex flex-col gap-2 text-sm font-bold">
                Code from your authenticator app
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  className={cn(FIELD, "font-mono tracking-[0.12em]")}
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                />
              </label>
            ) : null}
            <span className="text-[13px] font-semibold text-fg-2">Asked every time the account changes to root. Moving back to another account needs nothing.</span>
            {error ? <Notice tone="bad">{error}</Notice> : null}
            <DialogFooter>
              <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
                Cancel
              </button>
              <button type="submit" className={DANGER_BUTTON} disabled={busy || !password || (state.needsCode && !code.trim())}>
                {busy ? "Checking…" : "Use root"}
              </button>
            </DialogFooter>
          </form>
        ) : (
          <form onSubmit={submitChoice} className="flex flex-col gap-[18px]">
            <DialogHeader>
              <div className="flex items-center gap-3.5">
                <HomeioIcon name="terminal-tool" size={56} />
                <span className="flex flex-col gap-1">
                  <DialogTitle>Terminal account</DialogTitle>
                  <DialogDescription>The account the Terminal signs in as on this server.</DialogDescription>
                </span>
              </div>
            </DialogHeader>
            <div role="radiogroup" aria-label="Accounts on this server" className="flex flex-col rounded-[18px] bg-surface-2 px-1.5 py-1">
              {state.accounts.map((entry) => (
                <label
                  key={entry.name}
                  className={cn("flex min-h-[62px] items-center gap-3 rounded-[14px] px-2.5", picked === entry.name && "bg-accent-soft")}
                >
                  <input
                    type="radio"
                    name="terminal-account"
                    checked={picked === entry.name}
                    onChange={() => setPicked(entry.name)}
                    className="accent-[var(--accent)]"
                  />
                  <span className="flex flex-1 flex-col gap-0.5">
                    <span className="font-mono text-[15px] font-medium">{entry.name}</span>
                    <span className={cn("text-[13px] font-semibold", entry.root ? "text-warn-ink" : "text-fg-2")}>
                      {entry.root ? "Every command can change or delete anything on the server" : "sudo asks for its Linux password when a command needs root"}
                    </span>
                  </span>
                </label>
              ))}
            </div>
            <span className="text-[13px] font-semibold text-fg-2">
              Accounts that can sign in on this server. A terminal already open keeps its account until you close it.
            </span>
            {error ? <Notice tone="bad">{error}</Notice> : null}
            <DialogFooter>
              <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
                Cancel
              </button>
              <button type="submit" className={PRIMARY_BUTTON} disabled={busy}>
                {busy ? "Saving…" : "Save"}
              </button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
