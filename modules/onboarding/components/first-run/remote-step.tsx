"use client";

import type { CloudflareTunnelStatus } from "@/lib/shared/contracts/cloudflare-tunnel";
import type { TailscaleStatusPublic } from "@/lib/shared/contracts/tailscale";
import { cn } from "@/lib/utils";
import type { FirstRunAnswers } from "@/modules/onboarding/components/first-run/first-run-model";
import {
  ChoiceCard,
  RISE_340,
  StepError,
  StepFooter,
  WIZARD_FIELD,
  WizardField,
  errorMessage,
  sendJson,
} from "@/modules/onboarding/components/first-run/wizard-parts";
import { useEffect, useState } from "react";

type Choice = "tailscale" | "cloudflare" | "home";

async function readData<T>(url: string): Promise<T | null> {
  try {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return null;
    return ((await response.json()) as { data: T }).data;
  } catch {
    // A service that can't be read just shows as not set up.
    return null;
  }
}

export function RemoteStep({
  onBack,
  onDone,
}: {
  onBack: () => void;
  onDone: (answers: FirstRunAnswers | null) => Promise<void>;
}) {
  const [choice, setChoice] = useState<Choice>("tailscale");
  const [tailscale, setTailscale] = useState<TailscaleStatusPublic | null>(null);
  const [tunnel, setTunnel] = useState<CloudflareTunnelStatus | null>(null);
  const [authKey, setAuthKey] = useState("");
  const [domain, setDomain] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      readData<TailscaleStatusPublic>("/api/v1/system/tailscale/status"),
      readData<CloudflareTunnelStatus>("/api/v1/system/cloudflare-tunnel"),
    ]).then(([ts, cf]) => {
      if (cancelled) return;
      setTailscale(ts);
      setTunnel(cf);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const tailscaleOn = Boolean(tailscale?.connected);
  const tunnelOn = Boolean(tunnel?.running);
  const alreadyOn = (choice === "tailscale" && tailscaleOn) || (choice === "cloudflare" && tunnelOn);

  const next =
    choice === "home" || alreadyOn ? "Continue" : choice === "tailscale" ? "Connect Tailscale" : "Start the tunnel";
  const ready =
    choice === "home" ||
    alreadyOn ||
    (choice === "tailscale" ? authKey.trim().length > 0 : token.trim().length > 0 && domain.trim().length > 0);

  async function connect() {
    setBusy(true);
    setError(null);
    try {
      if (choice === "tailscale" && !tailscaleOn) {
        await sendJson("/api/v1/system/tailscale/install", "POST", { authKey: authKey.trim() }, "Tailscale couldn’t be installed.");
      }
      if (choice === "cloudflare" && !tunnelOn) {
        await sendJson("/api/v1/settings/cloudflare-tunnel", "PUT", { enabled: true, domain: domain.trim(), token: token.trim() }, "The tunnel settings couldn’t be saved.");
        await sendJson("/api/v1/system/cloudflare-tunnel", "POST", {}, "The tunnel couldn’t start.");
      }
      await onDone({ remote: choice === "tailscale" ? "Tailscale" : choice === "cloudflare" ? "Cloudflare Tunnel" : "Home only" });
    } catch (reason) {
      setError(errorMessage(reason, "That didn’t connect."));
      setBusy(false);
    }
  }

  return (
    <>
      <div className={cn("flex flex-col gap-3", RISE_340)}>
        <div role="radiogroup" aria-label="How you reach Homeio" className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <ChoiceCard
            checked={choice === "tailscale"}
            onSelect={() => setChoice("tailscale")}
            icon="tailscale"
            title="Tailscale"
            detail="Private. Only your devices can reach Homeio."
            badge={tailscaleOn ? "Connected" : "Recommended"}
          />
          <ChoiceCard
            checked={choice === "cloudflare"}
            onSelect={() => setChoice("cloudflare")}
            icon="public-access"
            title="Cloudflare Tunnel"
            detail="A public web address for apps you share."
            badge={tunnelOn ? "Connected" : undefined}
          />
          <ChoiceCard
            checked={choice === "home"}
            onSelect={() => setChoice("home")}
            icon="router"
            title="Home only"
            detail="Nothing leaves your network for now."
          />
        </div>
        {choice === "tailscale" && !tailscaleOn ? (
          <WizardField
            label="Tailscale auth key"
            hint={
              <>
                Make one in{" "}
                <a href="https://login.tailscale.com/admin/settings/keys" target="_blank" rel="noreferrer" className="font-bold text-link hover:underline">
                  Tailscale › Keys
                </a>
                .
              </>
            }
          >
            <input type="password" className={WIZARD_FIELD} placeholder="tskey-auth-…" value={authKey} onChange={(event) => setAuthKey(event.target.value)} />
          </WizardField>
        ) : null}
        {choice === "cloudflare" && !tunnelOn ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <WizardField label="Your domain">
              <input className={WIZARD_FIELD} placeholder="example.com" value={domain} onChange={(event) => setDomain(event.target.value)} />
            </WizardField>
            <WizardField label="Connector token">
              <input
                type="password"
                className={WIZARD_FIELD}
                placeholder="The install command, or just the token"
                value={token}
                onChange={(event) => setToken(event.target.value)}
              />
            </WizardField>
          </div>
        ) : null}
        {error ? <StepError>{error}</StepError> : null}
      </div>
      <StepFooter next={next} onNext={() => void connect()} nextDisabled={!ready} busy={busy} onBack={onBack} onSkip={() => void onDone(null)} />
    </>
  );
}
