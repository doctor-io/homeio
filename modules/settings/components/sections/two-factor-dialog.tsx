"use client";

import { Check, Copy, Download } from "@/components/icons/platform-icons";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { TwoFactorErrorCode, TwoFactorStatus } from "@/lib/shared/contracts/auth";
import { cn } from "@/lib/utils";
import {
  TwoFactorApiError,
  useDisableTwoFactor,
  useStartTwoFactorSetup,
  useVerifyTwoFactor,
} from "@/modules/settings/hooks/useTwoFactor";
import { Field, FIELD, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/modules/settings/components/settings-parts";
import { useState } from "react";

type Step = "intro" | "scan" | "verify" | "codes" | "disable";

const CODE_FIELD = cn(FIELD, "text-center font-mono text-base tracking-[0.2em]");

function describeError(error: unknown) {
  if (error instanceof TwoFactorApiError) return messageFor(error.code, error.message);
  return error instanceof Error ? error.message : "That didn’t work. Try again.";
}

function messageFor(code: TwoFactorErrorCode | "unknown", fallback: string) {
  switch (code) {
    case "invalid_totp":
      return "That code doesn’t match. Check the time on your device and try again.";
    case "invalid_backup_code":
      return "That backup code isn’t valid or has already been used.";
    case "too_many_attempts":
      return "Too many attempts. Wait a moment before trying again.";
    case "already_enabled":
      return "Two-factor is already on.";
    case "not_enabled":
      return "Two-factor isn’t on for this account.";
    case "no_pending_enrollment":
      return "The setup expired. Start again.";
    default:
      return fallback;
  }
}

function downloadCodes(codes: string[]) {
  const text = [
    "Homeio two-factor backup codes",
    `Made ${new Date().toISOString()}`,
    "",
    "Each code works once. Keep them somewhere safe: they are the only way",
    "to sign in if you lose your authenticator app.",
    "",
    ...codes,
    "",
  ].join("\n");
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "homeio-2fa-backup-codes.txt";
  link.click();
  URL.revokeObjectURL(url);
}

/** Turning two-factor on (scan, confirm, save the codes) or off, in one dialog. */
export function TwoFactorDialog({
  status,
  onOpenChange,
}: {
  status: TwoFactorStatus;
  onOpenChange: (open: boolean) => void;
}) {
  const [step, setStep] = useState<Step>(status.enabled ? "disable" : "intro");
  const [setup, setSetup] = useState<{ secret: string; qrCodeSvg: string } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const start = useStartTwoFactorSetup();
  const verify = useVerifyTwoFactor();
  const disable = useDisableTwoFactor();

  async function begin() {
    try {
      const data = await start.mutateAsync();
      setSetup(data);
      setStep("scan");
    } catch {
      // The mutation keeps the error for the line below.
    }
  }

  async function confirm() {
    if (!code.trim()) return;
    try {
      const result = await verify.mutateAsync({ code: code.trim() });
      setCodes(result.backupCodes);
      setCode("");
      setStep("codes");
    } catch {
      // Shown from the mutation.
    }
  }

  async function turnOff() {
    if (!code.trim()) return;
    try {
      await disable.mutateAsync({ code: code.trim() });
      // The server ends the session; go to sign-in rather than wait for a 401.
      window.location.href = "/login";
    } catch {
      // Shown from the mutation.
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // The text stays on screen to copy by hand.
    }
  }

  // The codes are shown once; closing before saving them would lose them.
  const locked = step === "codes" && !saved;

  return (
    <Dialog open onOpenChange={(open) => !locked && onOpenChange(open)}>
      <DialogContent showCloseButton={!locked} className="max-h-[88vh] overflow-y-auto sm:max-w-[520px]">
        {step === "intro" ? (
          <>
            <DialogHeader>
              <DialogTitle>Turn on two-factor</DialogTitle>
              <DialogDescription>
                After the password, sign-in asks for a 6-digit code from an authenticator app such as Google Authenticator, 1Password or Aegis.
              </DialogDescription>
            </DialogHeader>
            {start.error ? <Notice tone="bad">{describeError(start.error)}</Notice> : null}
            <DialogFooter>
              <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
                Cancel
              </button>
              <button type="button" className={PRIMARY_BUTTON} disabled={start.isPending} onClick={() => void begin()}>
                {start.isPending ? "Preparing…" : "Start"}
              </button>
            </DialogFooter>
          </>
        ) : null}

        {step === "scan" && setup ? (
          <>
            <DialogHeader>
              <DialogTitle>Scan with your authenticator</DialogTitle>
              <DialogDescription>Add an account in the app and scan this code. No camera? Type the key instead.</DialogDescription>
            </DialogHeader>
            <div className="flex flex-wrap items-center gap-4">
              <div
                className="size-44 shrink-0 rounded-2xl bg-white p-2 shadow-[0_2px_10px_rgba(0,0,0,0.12)]"
                // The setup endpoint returns a complete <svg> the server builds itself.
                dangerouslySetInnerHTML={{ __html: setup.qrCodeSvg }}
              />
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <span className="text-[13px] font-bold text-fg-2">Key</span>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 rounded-xl bg-bg px-3 py-2 font-mono text-[13px] break-all">{setup.secret}</code>
                  <button
                    type="button"
                    aria-label="Copy the key"
                    onClick={() => void copy(setup.secret)}
                    className="flex size-[34px] shrink-0 items-center justify-center rounded-full bg-surface-2 hover:bg-surface-3"
                  >
                    {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                  </button>
                </div>
              </div>
            </div>
            <DialogFooter>
              <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
                Cancel
              </button>
              <button type="button" className={PRIMARY_BUTTON} onClick={() => setStep("verify")}>
                Next
              </button>
            </DialogFooter>
          </>
        ) : null}

        {step === "verify" ? (
          <form
            className="flex flex-col gap-3.5"
            onSubmit={(event) => {
              event.preventDefault();
              void confirm();
            }}
          >
            <DialogHeader>
              <DialogTitle>Type the code</DialogTitle>
              <DialogDescription>The 6 digits your authenticator shows for Homeio right now.</DialogDescription>
            </DialogHeader>
            <input
              autoFocus
              aria-label="Code"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="123456"
              className={CODE_FIELD}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\s+/g, ""))}
            />
            {verify.error ? <Notice tone="bad">{describeError(verify.error)}</Notice> : null}
            <DialogFooter>
              <button type="button" className={SECONDARY_BUTTON} onClick={() => setStep("scan")}>
                Back
              </button>
              <button type="submit" className={PRIMARY_BUTTON} disabled={verify.isPending || !code.trim()}>
                {verify.isPending ? "Checking…" : "Turn on"}
              </button>
            </DialogFooter>
          </form>
        ) : null}

        {step === "codes" ? (
          <>
            <DialogHeader>
              <DialogTitle>Save your backup codes</DialogTitle>
              <DialogDescription>
                If you lose your authenticator, each of these signs you in once. They aren’t shown again.
              </DialogDescription>
            </DialogHeader>
            <div className="grid grid-cols-2 gap-2 rounded-2xl bg-bg p-3.5 font-mono text-[13px] tracking-[0.16em]">
              {codes.map((entry) => (
                <span key={entry} className="select-all tabular-nums">
                  {entry}
                </span>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={cn(SECONDARY_BUTTON, "inline-flex items-center gap-2")} onClick={() => void copy(codes.join("\n"))}>
                <Copy className="size-4" /> Copy all
              </button>
              <button type="button" className={cn(SECONDARY_BUTTON, "inline-flex items-center gap-2")} onClick={() => downloadCodes(codes)}>
                <Download className="size-4" /> Download
              </button>
            </div>
            <label className="flex items-center gap-2.5 text-sm font-semibold">
              <input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} className="size-4 accent-[var(--accent-fill)]" />
              I saved these codes somewhere safe
            </label>
            <DialogFooter>
              <button type="button" className={PRIMARY_BUTTON} disabled={!saved} onClick={() => onOpenChange(false)}>
                Done
              </button>
            </DialogFooter>
          </>
        ) : null}

        {step === "disable" ? (
          <form
            className="flex flex-col gap-3.5"
            onSubmit={(event) => {
              event.preventDefault();
              void turnOff();
            }}
          >
            <DialogHeader>
              <DialogTitle>Turn off two-factor?</DialogTitle>
              <DialogDescription>
                Sign-in will only ask for the password. You’ll be signed out and need to sign in again.
              </DialogDescription>
            </DialogHeader>
            <Field label="A code from your authenticator, or a backup code">
              <input
                autoFocus
                autoComplete="one-time-code"
                placeholder="123456"
                className={CODE_FIELD}
                value={code}
                onChange={(event) => setCode(event.target.value)}
              />
            </Field>
            {disable.error ? <Notice tone="bad">{describeError(disable.error)}</Notice> : null}
            <DialogFooter>
              <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
                Cancel
              </button>
              <button type="submit" className={cn(PRIMARY_BUTTON, "bg-danger-fill")} disabled={disable.isPending || !code.trim()}>
                {disable.isPending ? "Turning off…" : "Turn off"}
              </button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
