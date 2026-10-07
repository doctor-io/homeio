"use client";

import type { TwoFactorStatus } from "@/lib/shared/contracts/auth";
import { cn } from "@/lib/utils";
import { TwoFactorDialog } from "@/modules/settings/components/sections/two-factor-dialog";
import {
  Card,
  CardGrid,
  Chip,
  Gallery,
  GalleryItem,
  Hero,
  Notice,
  PRIMARY_BUTTON,
  Row,
  RowButton,
} from "@/modules/settings/components/settings-parts";
import { useCallback, useEffect, useState } from "react";

type Pairing = {
  url: string;
  qrSvg: string;
  expiresAt: string;
  /** The address encoded in the QR, which is not always the one in the URL bar. */
  origin: string;
  /** False when the server knows that address cannot work from a phone. */
  reachable: boolean;
  reason?: "loopback" | "mdns";
};

function secondsLeft(expiresAt: string) {
  return Math.max(0, Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 1000));
}

function countdown(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * The QR is a credential while it is on screen, so it disappears the moment it
 * expires, and the countdown says how long the thing being held up stays live.
 */
function PairPhone({ disabled }: { disabled: boolean }) {
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [remaining, setRemaining] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mint = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/v1/auth/pairing", { method: "POST" });
      if (!response.ok) throw new Error("A pairing code couldn’t be made.");
      const json = (await response.json()) as { data: Pairing };
      setPairing(json.data);
      setRemaining(secondsLeft(json.data.expiresAt));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!pairing) return;
    const timer = setInterval(() => {
      const left = secondsLeft(pairing.expiresAt);
      setRemaining(left);
      if (left === 0) setPairing(null);
    }, 500);
    return () => clearInterval(timer);
  }, [pairing]);

  return (
    <div className="flex flex-wrap items-center gap-4 pt-1.5 pb-2.5">
      {pairing ? (
        <div
          role="img"
          aria-label="Pairing code"
          className="size-[132px] shrink-0 rounded-2xl bg-white p-2 shadow-[0_2px_10px_rgba(0,0,0,0.12)] [&_svg]:size-full"
          // The endpoint returns a complete <svg> the server builds itself.
          dangerouslySetInnerHTML={{ __html: pairing.qrSvg }}
        />
      ) : (
        <button
          type="button"
          onClick={() => void mint()}
          disabled={busy || disabled}
          className={cn(PRIMARY_BUTTON, "h-[132px] w-[132px] rounded-2xl whitespace-normal")}
        >
          {busy ? "Making a code…" : "Show a code"}
        </button>
      )}
      <span className="flex min-w-[min(100%,220px)] flex-1 flex-col gap-1.5">
        <span className="text-sm font-bold">Scan with the Homeio app to sign in on a phone.</span>
        {pairing ? (
          <>
            <span className={cn("text-[13px] font-medium tabular-nums", remaining <= 10 ? "text-warn-ink" : "text-fg-2")}>
              Single use, expires in {countdown(remaining)}. It points at {pairing.origin}.
            </span>
            <button type="button" onClick={() => void mint()} disabled={busy} className="self-start text-[13px] font-extrabold text-link hover:underline">
              New code
            </button>
          </>
        ) : (
          <span className="text-[13px] font-medium text-fg-2">The phone is signed in as you: treat the code like a password while it’s up.</span>
        )}
        {pairing && !pairing.reachable ? (
          <span role="alert" className="text-[13px] font-semibold text-warn-ink">
            {pairing.reason === "mdns"
              ? "That is a .local name, which Android often can’t find. Open Homeio at its IP or tailnet address, then show a new code."
              : "That address only works on this machine. Open Homeio from another device, or connect Tailscale, then show a new code."}
          </span>
        ) : null}
        {error ? (
          <span role="alert" className="text-[13px] font-semibold text-danger-ink">
            {error}
          </span>
        ) : null}
      </span>
    </div>
  );
}

function formatDay(iso: string | null) {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString(undefined, { day: "numeric", month: "long" });
}

export function UsersSection({
  username,
  twoFactor,
  isDemoMode,
}: {
  username: string;
  twoFactor: TwoFactorStatus;
  isDemoMode: boolean;
}) {
  const [twoFactorOpen, setTwoFactorOpen] = useState(false);
  const since = formatDay(twoFactor.enrolledAt);
  const browser = typeof navigator === "undefined" ? "This browser" : browserName(navigator.userAgent);

  return (
    <>
      {isDemoMode ? <Notice tone="info">This is the demo: sign-in settings can’t be changed.</Notice> : null}
      <Hero
        label="Users and access"
        avatar={username.charAt(0).toUpperCase() || "?"}
        title={username}
        sub={`The only account on this server · unlocks with a password${twoFactor.enabled ? " and a code" : ""}`}
        chips={[
          twoFactor.enabled ? { text: "Two-factor on", tone: "ok" } : { text: "Two-factor off", tone: "warn" },
          { text: "No passkey yet", tone: "off" },
        ]}
      />
      <CardGrid>
        <Card title="Signing in">
          <Row icon="backup-code" label="Password" hint="Chosen when this server was set up" />
          <Row icon="secret-key" label="Two-factor" hint={twoFactor.enabled ? (since ? `On since ${since}` : "On") : "A code from your phone after the password"}>
            {twoFactor.enabled ? <Chip tone="ok">Authenticator app</Chip> : null}
            <RowButton tone={twoFactor.enabled ? "default" : "primary"} disabled={isDemoMode} onClick={() => setTwoFactorOpen(true)}>
              {twoFactor.enabled ? "Turn off" : "Turn on"}
            </RowButton>
          </Row>
          <Row icon="backup-code" label="Passkey" hint="Face, fingerprint or a security key" disabled>
            <RowButton tone="primary" disabled>
              Add
            </RowButton>
          </Row>
        </Card>
        <Card title="Signed-in devices" roadmap>
          <Gallery cols={2}>
            <GalleryItem icon="settings-general" title={browser} sub="This browser" chip="Now" tone="info" />
          </Gallery>
        </Card>
        <Card title="Pair another phone">
          <PairPhone disabled={isDemoMode} />
        </Card>
      </CardGrid>
      {twoFactorOpen ? <TwoFactorDialog status={twoFactor} onOpenChange={setTwoFactorOpen} /> : null}
    </>
  );
}

/** "Chrome on macOS", from the user agent. */
export function browserName(userAgent: string) {
  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /Firefox\//.test(userAgent)
      ? "Firefox"
      : /Chrome\//.test(userAgent)
        ? "Chrome"
        : /Safari\//.test(userAgent)
          ? "Safari"
          : "Browser";
  const os = /Android/.test(userAgent)
    ? "Android"
    : /iPhone|iPad/.test(userAgent)
      ? "iOS"
      : /Mac OS X/.test(userAgent)
        ? "macOS"
        : /Windows/.test(userAgent)
          ? "Windows"
          : /Linux/.test(userAgent)
            ? "Linux"
            : null;
  return os ? `${browser} on ${os}` : browser;
}
