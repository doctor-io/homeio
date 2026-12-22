"use client";

import type { AccountOverview, SignedInDevice, TwoFactorStatus } from "@/lib/shared/contracts/auth";
import type { RemoteAccessAccount } from "@/lib/shared/contracts/remote-access";
import { cn } from "@/lib/utils";
import { PasswordDialog } from "@/modules/settings/components/sections/password-dialog";
import { ACCOUNT_PAGE } from "@/modules/settings/components/sections/remote-access-dialog";
import { useRemoteAccess } from "@/modules/settings/hooks/useRemoteAccess";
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
  RowValue,
} from "@/modules/settings/components/settings-parts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";

const ACCOUNT_QUERY_KEY = ["settings", "account"] as const;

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
      setError(reason instanceof Error ? reason.message : "That didn’t work. Try again.");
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

const DAY = 86_400_000;
const PLAN_NAMES = { monthly: "Monthly", yearly: "Yearly", founder: "Founder" } as const;
const day = (ms: number, year = false) =>
  new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "long", ...(year ? { year: "numeric" } : {}) });

/** The plan row of the homeio.me card. Boards CSet_meTrial / mePaid / mePaused. */
export function planSummary(account: RemoteAccessAccount, domain: string | null, now = Date.now()) {
  if (account.status === "trial") {
    const days = Math.max(0, Math.ceil((account.accessUntil - now) / DAY));
    return { chip: "Free trial", tone: "info" as const, hint: `${days} ${days === 1 ? "day" : "days"} left · ends ${day(account.accessUntil)}` };
  }
  if (account.status === "active") {
    const plan = account.plan ? `${PLAN_NAMES[account.plan]} · ` : "";
    return { chip: "Premium", tone: "ok" as const, hint: `${plan}renews on ${day(account.accessUntil, true)}` };
  }
  const ended = `${account.plan ? "Premium" : "Trial"} ended ${day(account.accessUntil)}`;
  return { chip: "Paused", tone: "warn" as const, hint: domain ? `${ended} · ${domain} kept until ${day(account.nameKeptUntil)}` : ended };
}

/** Boards CSet_meTrial / mePaid / mePaused / meNone. Nothing for a beta name claimed before accounts. */
function HomeioMeCard({ onOpenNetwork }: { onOpenNetwork: () => void }) {
  const remote = useRemoteAccess().data;
  if (!remote) return null;
  const account = remote.account;
  if (!account) {
    if (remote.enabled) return null;
    return (
      <Card title="homeio.me">
        <Row icon="cloud-on-demand" label="Remote access" hint="Reach this server from anywhere at a name.homeio.me address · free for 30 days">
          <RowButton onClick={onOpenNetwork}>Set up</RowButton>
        </Row>
      </Card>
    );
  }
  const plan = planSummary(account, remote.domain);
  return (
    <Card title="homeio.me">
      <Row icon="mail" label="Account" hint="Signed in with a code sent by email">
        <RowValue>{account.email}</RowValue>
      </Row>
      <Row icon="cloud-on-demand" label="Plan" hint={plan.hint}>
        <Chip tone={plan.tone}>{plan.chip}</Chip>
      </Row>
      {account.status === "active" ? (
        <Row icon="secret-key" label="Billing" hint="Invoices, card and plan on homeio.me">
          <RowButton href={ACCOUNT_PAGE}>Manage</RowButton>
        </Row>
      ) : (
        <Row
          icon="secret-key"
          label="Premium"
          hint={account.status === "trial" ? `${remote.price} · the days left are kept` : "Remote access comes back as soon as you pay"}
        >
          <RowButton tone="primary" href={ACCOUNT_PAGE}>
            Choose a plan
          </RowButton>
        </Row>
      )}
    </Card>
  );
}

export function UsersSection({
  username,
  twoFactor,
  isDemoMode,
  onOpenNetwork,
}: {
  username: string;
  twoFactor: TwoFactorStatus;
  isDemoMode: boolean;
  onOpenNetwork: () => void;
}) {
  const [twoFactorOpen, setTwoFactorOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const since = formatDay(twoFactor.enrolledAt);
  const queryClient = useQueryClient();
  const account = useQuery({
    queryKey: ACCOUNT_QUERY_KEY,
    queryFn: async () => {
      const response = await fetch("/api/v1/auth/account", { cache: "no-store" });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      return ((await response.json()) as { data: AccountOverview }).data;
    },
  });
  const signOut = useMutation({
    mutationFn: async (device: SignedInDevice) => {
      const response = await fetch(`/api/v1/auth/devices/${encodeURIComponent(device.id)}`, { method: "DELETE" });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ACCOUNT_QUERY_KEY }),
  });
  const changedOn = formatDay(account.data?.passwordChangedAt ?? null);

  return (
    <>
      {isDemoMode ? <Notice tone="info">This is the demo: sign-in settings can’t be changed.</Notice> : null}
      <Hero
        label="Account and access"
        avatar={username.charAt(0).toUpperCase() || "?"}
        title={username}
        sub={`The only account on this server · unlocks with a password${twoFactor.enabled ? " and a code" : ""}`}
        chips={[
          twoFactor.enabled ? { text: "Two-factor on", tone: "ok" } : { text: "Two-factor off", tone: "warn" },
        ]}
      />
      <CardGrid>
        <Card title="Signing in">
          <Row icon="backup-code" label="Password" hint={changedOn ? `Changed ${changedOn}` : "Chosen when this server was set up"}>
            <RowButton disabled={isDemoMode} onClick={() => setPasswordOpen(true)}>
              Change
            </RowButton>
          </Row>
          <Row icon="secret-key" label="Two-factor" hint={twoFactor.enabled ? (since ? `On since ${since}` : "On") : "A code from your phone after the password"}>
            {twoFactor.enabled ? <Chip tone="ok">Authenticator app</Chip> : null}
            <RowButton tone={twoFactor.enabled ? "default" : "primary"} disabled={isDemoMode} onClick={() => setTwoFactorOpen(true)}>
              {twoFactor.enabled ? "Turn off" : "Turn on"}
            </RowButton>
          </Row>
        </Card>
        <Card title="Signed-in devices">
          <Gallery cols={2}>
            {(account.data?.devices ?? []).map((device) => (
              <GalleryItem
                key={device.id}
                icon={isHomeioApp(device.userAgent) ? "phone" : "machines"}
                title={deviceName(device.userAgent)}
                sub={
                  device.current
                    ? `This browser${device.ip ? ` · ${networkOf(device.ip)}` : ""}`
                    : [device.ip ? networkOf(device.ip) : null, `since ${formatDay(device.signedInAt)}`].filter(Boolean).join(" · ")
                }
                chip={device.current ? "Now" : seenLabel(device.lastSeenAt)}
                tone={device.current ? "info" : Date.now() - new Date(device.lastSeenAt).getTime() < 10 * 60_000 ? "ok" : "off"}
                action={
                  device.current
                    ? undefined
                    : { label: "Remove", onClick: () => signOut.mutate(device), disabled: isDemoMode || signOut.isPending }
                }
              />
            ))}
          </Gallery>
        </Card>
        <Card title="Pair another phone">
          <PairPhone disabled={isDemoMode} />
        </Card>
        {isDemoMode ? null : <HomeioMeCard onOpenNetwork={onOpenNetwork} />}
      </CardGrid>
      {twoFactorOpen ? <TwoFactorDialog status={twoFactor} onOpenChange={setTwoFactorOpen} /> : null}
      {passwordOpen ? (
        <PasswordDialog onOpenChange={setPasswordOpen} onChanged={() => void queryClient.invalidateQueries({ queryKey: ACCOUNT_QUERY_KEY })} />
      ) : null}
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

/** The phone app is a WebView: Android marks it "wv". */
export function isHomeioApp(userAgent: string | null) {
  return Boolean(userAgent && /; wv\)/.test(userAgent));
}

/** "Chrome on macOS", or "Homeio app, Android". */
export function deviceName(userAgent: string | null) {
  if (!userAgent) return "Unknown device";
  return isHomeioApp(userAgent) ? "Homeio app, Android" : browserName(userAgent);
}

/** Where an address is, as the owner would say it. */
export function networkOf(ip: string) {
  const v4 = ip.replace(/^::ffff:/, "");
  const [a, b] = v4.split(".").map(Number);
  if (a === 100 && b >= 64 && b <= 127) return "Tailscale";
  if (ip === "::1" || a === 127) return "On the server itself";
  if (a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || ip === "::1" || /^f[cd]/i.test(ip)) {
    return `${v4} · home`;
  }
  return `${v4} · internet`;
}

/** "Active" within 10 minutes, then "Today 08:12", "Yesterday" or the day. */
export function seenLabel(iso: string, now = Date.now()) {
  const date = new Date(iso);
  if (now - date.getTime() < 10 * 60_000) return "Active";
  const today = new Date(now);
  if (date.toDateString() === today.toDateString()) {
    return `Today ${date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
  }
  if (date.toDateString() === new Date(now - 86_400_000).toDateString()) return "Yesterday";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
