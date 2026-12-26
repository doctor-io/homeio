"use client";

import { copyAndTell } from "@/lib/client/copy-text";
import { Clock, Copy, Download } from "@/components/icons/platform-icons";
import type { TwoFactorSetupResponse } from "@/lib/shared/contracts/auth";
import { cn } from "@/lib/utils";
import type { FirstRunAnswers } from "@/modules/onboarding/components/first-run/first-run-model";
import { HowTo, RISE, RISE_340, StepError, StepFooter, errorMessage } from "@/modules/onboarding/components/first-run/wizard-parts";
import { TwoFactorApiError, useStartTwoFactorSetup, useVerifyTwoFactor } from "@/modules/settings/hooks/useTwoFactor";
import { useCallback, useEffect, useRef, useState } from "react";

const PANEL = "flex flex-wrap items-center gap-7 rounded-[26px] bg-[rgba(17,19,24,0.04)] p-[18px] dark:bg-white/5";

/** A server-made QR code on its white tile. */
function QrTile({ svg, label }: { svg: string | null; label: string }) {
  return (
    <div
      role="img"
      aria-label={label}
      className="flex size-[208px] shrink-0 items-center justify-center rounded-[22px] bg-white p-3.5 shadow-[0_6px_20px_rgba(0,0,0,0.12)] [&_svg]:size-full"
      // The endpoints return a complete <svg> the server builds itself.
      dangerouslySetInnerHTML={svg ? { __html: svg } : undefined}
    >
      {svg ? undefined : <span className="text-sm font-semibold text-[#4B515C]">Making a code…</span>}
    </div>
  );
}

const ERRORS: Record<string, string> = {
  invalid_totp: "That code doesn’t match. Check the time on your phone and try the next one.",
  already_enabled: "Two-factor is already on.",
  no_pending_enrollment: "The setup expired. Go back and come here again.",
  too_many_attempts: "Too many tries. Wait a minute, then try again.",
};

function twoFactorError(reason: unknown) {
  if (reason instanceof TwoFactorApiError) return ERRORS[reason.code] ?? reason.message;
  return errorMessage(reason, "Something went wrong. Try again.");
}

/** Six boxes over one real input, so typing, pasting and one-time-code fill all work. */
function CodeBoxes({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="relative mt-1 flex gap-2">
      {Array.from({ length: 6 }, (_, index) => (
        <span
          key={index}
          aria-hidden
          className={cn(
            "flex h-[52px] w-11 items-center justify-center rounded-[14px] bg-surface text-2xl font-extrabold",
            index === Math.min(value.length, 5) ? "border-2 border-accent-fill" : "border border-line-strong",
          )}
        >
          {value[index] ?? ""}
        </span>
      ))}
      <input
        aria-label="6-digit code"
        inputMode="numeric"
        autoComplete="one-time-code"
        value={value}
        onChange={(event) => onChange(event.target.value.replace(/\D/g, "").slice(0, 6))}
        className="absolute inset-0 cursor-text opacity-0"
      />
    </div>
  );
}

function downloadCodes(codes: string[]) {
  const text = ["Homeio two-factor backup codes", "", "Each code works once.", "", ...codes, ""].join("\n");
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "homeio-2fa-backup-codes.txt";
  link.click();
  URL.revokeObjectURL(url);
}

export function TwoFactorStep({
  onBack,
  onDone,
}: {
  onBack: () => void;
  onDone: (answers: FirstRunAnswers | null) => Promise<void>;
}) {
  const start = useStartTwoFactorSetup();
  const verify = useVerifyTwoFactor();
  const [setup, setSetup] = useState<TwoFactorSetupResponse | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Resuming setup after turning it on: the server says so when asked again.
  const [alreadyOn, setAlreadyOn] = useState(false);
  const { mutateAsync: begin } = start;

  // The code appears with the step, as on the canvas. Started once: each
  // start replaces the server's pending secret, so a second one (React mounts
  // twice in development) would leave the screen showing the wrong code.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    begin()
      .then(setSetup)
      .catch((reason: unknown) => {
        if (reason instanceof TwoFactorApiError && reason.code === "already_enabled") setAlreadyOn(true);
        else setError(twoFactorError(reason));
      });
  }, [begin]);

  async function turnOn() {
    setError(null);
    try {
      const result = await verify.mutateAsync({ code });
      setCodes(result.backupCodes);
    } catch (reason) {
      setError(twoFactorError(reason));
      setCode("");
    }
  }

  if (alreadyOn) {
    return (
      <>
        <p className={cn("rounded-2xl bg-ok-soft px-4 py-3 text-sm font-bold text-ok-ink", RISE)}>Two-factor is already on for this account.</p>
        <StepFooter next="Continue" onNext={() => void onDone({ twoFactor: true })} onBack={onBack} />
      </>
    );
  }

  if (codes) {
    return (
      <>
        <div className={cn("flex flex-col gap-3", RISE)}>
          <p className="text-[15px] font-bold">Two-factor is on. Keep these backup codes: each signs you in once if you lose your phone, and they aren’t shown again.</p>
          <div className="grid grid-cols-2 gap-2 rounded-2xl bg-surface p-3.5 font-mono text-sm tracking-[0.16em] sm:grid-cols-5">
            {codes.map((entry) => (
              <span key={entry} className="select-all">
                {entry}
              </span>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="flex h-[38px] items-center gap-2 rounded-full bg-window-control px-4 text-sm font-bold hover:bg-hover" onClick={() => void copyAndTell(codes.join("\n"), "Codes")}>
              <Copy className="size-4" /> Copy
            </button>
            <button type="button" className="flex h-[38px] items-center gap-2 rounded-full bg-window-control px-4 text-sm font-bold hover:bg-hover" onClick={() => downloadCodes(codes)}>
              <Download className="size-4" /> Download
            </button>
            <label className="ml-auto flex items-center gap-2 text-sm font-bold">
              <input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} className="size-4 accent-[var(--accent-fill)]" />I saved them
            </label>
          </div>
        </div>
        <StepFooter next="Continue" onNext={() => void onDone({ twoFactor: true })} nextDisabled={!saved} />
      </>
    );
  }

  return (
    <>
      <div className={cn(PANEL, RISE_340)}>
        <QrTile svg={setup?.qrCodeSvg ?? null} label="Code for your authenticator app" />
        <div className="flex min-w-[220px] flex-1 flex-col gap-3.5">
          <HowTo lines={["Open an authenticator app (Aegis, 2FAS…)", "Scan this code", "Type the 6-digit code it shows"]} />
          <CodeBoxes value={code} onChange={setCode} />
          {setup ? <span className="font-mono text-xs break-all text-fg-2">Or type the key: {setup.secret}</span> : null}
        </div>
      </div>
      {error ? <StepError>{error}</StepError> : null}
      <StepFooter
        next="Turn on"
        onNext={() => void turnOn()}
        nextDisabled={code.length !== 6 || !setup}
        busy={verify.isPending}
        onBack={onBack}
        onSkip={() => void onDone(null)}
      />
    </>
  );
}

type Pairing = { qrSvg: string; expiresAt: string; origin: string; reachable: boolean; reason?: "loopback" | "mdns" };

function secondsLeft(expiresAt: string) {
  return Math.max(0, Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 1000));
}

export function PhoneStep({ onBack, onDone }: { onBack: () => void; onDone: (answers: FirstRunAnswers | null) => Promise<void> }) {
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [remaining, setRemaining] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const mint = useCallback(async () => {
    setError(null);
    try {
      const response = await fetch("/api/v1/auth/pairing", { method: "POST" });
      if (!response.ok) throw new Error("A pairing code couldn’t be made.");
      const json = (await response.json()) as { data: Pairing };
      setPairing(json.data);
      setRemaining(secondsLeft(json.data.expiresAt));
    } catch (reason) {
      setError(errorMessage(reason, "A pairing code couldn’t be made."));
    }
  }, []);

  useEffect(() => {
    void mint();
  }, [mint]);

  useEffect(() => {
    if (!pairing) return;
    const timer = setInterval(() => {
      const left = secondsLeft(pairing.expiresAt);
      setRemaining(left);
      // An expired code leaves the screen rather than invite a failed scan.
      if (left === 0) setPairing(null);
    }, 500);
    return () => clearInterval(timer);
  }, [pairing]);

  return (
    <>
      <div className={cn(PANEL, RISE_340)}>
        <QrTile svg={pairing?.qrSvg ?? null} label="Pairing code for the Homeio app" />
        <div className="flex min-w-[220px] flex-1 flex-col gap-3.5">
          <HowTo lines={["Install Homeio on your phone", "Tap Scan a pairing code", "Point it at this code"]} />
          <span className="flex items-center gap-2 text-[13.5px] font-bold text-fg-2">
            <Clock className="size-4" />
            {pairing ? `Single use · expires in ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")} · ` : "Expired · "}
            <button type="button" onClick={() => void mint()} className="text-link hover:underline">
              New code
            </button>
          </span>
          {pairing && !pairing.reachable ? (
            <span role="alert" className="text-[13px] font-semibold text-warn-ink">
              {pairing.reason === "mdns"
                ? "This page is open at a .local name, which phones often can’t find. Open Homeio at its IP address, then make a new code."
                : "This page is open at an address only this computer knows. Open Homeio from its IP address, then make a new code."}
            </span>
          ) : null}
        </div>
      </div>
      {error ? <StepError>{error}</StepError> : null}
      <StepFooter next="I have scanned it" onNext={() => void onDone({ phone: true })} onBack={onBack} onSkip={() => void onDone(null)} />
    </>
  );
}
