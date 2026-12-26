"use client";

import { copyAndTell } from "@/lib/client/copy-text";
import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Copy, ExternalLink } from "@/components/icons/platform-icons";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { ACCOUNT_PAGE, REMOTE_ACCESS_PRICE_FALLBACK, type RemoteAccessAccount, type RemoteAccessNameCheck, type RemoteAccessStatus } from "@/lib/shared/contracts/remote-access";
import { apiJson } from "@/modules/settings/components/sections/settings-api";
import { REMOTE_ACCESS_KEY, useRemoteAccess } from "@/modules/settings/hooks/useRemoteAccess";
import { Notice, PRIMARY_BUTTON, SECONDARY_BUTTON, errorText } from "@/modules/settings/components/settings-parts";

const URL = "/api/v1/settings/remote-access";

export const DANGER_BUTTON = "h-11 shrink-0 rounded-full bg-danger-soft px-5 text-[15px] font-extrabold whitespace-nowrap text-danger-ink disabled:opacity-50";
export const LIST = "m-0 flex list-none flex-col overflow-hidden rounded-[18px] border border-line p-0";
export const ITEM = "flex min-h-[60px] items-center gap-3 border-t border-line px-4 py-2 first:border-t-0";
export const TAG = "inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[13px] font-extrabold whitespace-nowrap";

function Tick({ state }: { state: "done" | "busy" | "todo" | "bad" }) {
  if (state === "busy") return <span role="img" aria-label="In progress" className="size-5 shrink-0 animate-spin rounded-full border-[3px] border-line border-t-accent-fill" />;
  if (state === "done")
    return (
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-accent-fill text-white">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10" /></svg>
      </span>
    );
  return <span className={cn("size-5 shrink-0 rounded-full border-2", state === "bad" ? "border-[#E5484D]" : "border-fg-2")} />;
}

export function Step({ state, title, hint }: { state: "done" | "busy" | "todo" | "bad"; title: string; hint: string }) {
  return (
    <li className={ITEM}>
      <Tick state={state} />
      <span className="flex min-w-0 grow flex-col">
        <span className="text-[15px] font-extrabold">{title}</span>
        <span className="text-[13px] font-semibold text-fg-2">{hint}</span>
      </span>
    </li>
  );
}

export { ACCOUNT_PAGE };
const DAY = 86_400_000;
/** "30 December", with the year only when it is not this year. */
const dateOf = (ms: number) => {
  const d = new Date(ms);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
};

/** Trial, Premium, or Beta for a name claimed before accounts. */
function PlanTag({ account }: { account: RemoteAccessAccount | null }) {
  const days = account ? Math.max(0, Math.ceil((account.accessUntil - Date.now()) / DAY)) : 0;
  const text = !account ? "Beta" : account.status === "trial" ? `Trial · ${days} ${days === 1 ? "day" : "days"} left` : "Premium";
  return <span className={cn(TAG, "bg-accent-soft text-accent-ink")}>{text}</span>;
}

const listOf = (names: string[]) => new Intl.ListFormat("en-GB").format(names);

/** Which end it was: a trial, or a plan that was paid. */
const planEnded = (account: RemoteAccessAccount) => `${account.plan ? "Premium" : "Your free trial"} ended on ${dateOf(account.accessUntil)}.`;

function PriceNote({ price }: { price: string }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-[18px] bg-accent-soft px-4 py-3.5 text-[13px] leading-[1.45] font-semibold">
      <span className="text-[15px] font-extrabold first-letter:uppercase">{price}</span>
      <span className="text-fg-2">Homeio is free and open source. Premium pays for the relay and keeps the project going.</span>
    </div>
  );
}

/** Boards CTrialEndX 7-11 and CRemote_signin / code / setup / connecting / on / trial / paused / error / full. */
export function RemoteAccessDialog({
  twoFactorOn,
  onOpenChange,
  onTurnOnTwoFactor,
  onSetUpTailscale,
}: {
  twoFactorOn: boolean;
  onOpenChange: (open: boolean) => void;
  onTurnOnTwoFactor: () => void;
  onSetUpTailscale: () => void;
}) {
  const queryClient = useQueryClient();
  const status = useRemoteAccess(true);
  const price = status.data?.price ?? REMOTE_ACCESS_PRICE_FALLBACK;
  const [name, setName] = useState("");
  const [check, setCheck] = useState<RemoteAccessNameCheck | null>(null);
  const [full, setFull] = useState(false);
  const [starting, setStarting] = useState(false);
  const [turningOff, setTurningOff] = useState(false);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [resendIn, setResendIn] = useState(0);
  const save = (data: RemoteAccessStatus) => queryClient.setQueryData(REMOTE_ACCESS_KEY, data);

  // Availability as you type, once the name settles.
  useEffect(() => {
    const value = name.trim().toLowerCase();
    if (value.length < 3) return setCheck(null);
    const timer = setTimeout(() => {
      apiJson<RemoteAccessNameCheck>(`${URL}/name?name=${encodeURIComponent(value)}`).then(setCheck, () => setCheck(null));
    }, 400);
    return () => clearTimeout(timer);
  }, [name]);

  const enable = useMutation({
    mutationFn: () => apiJson<RemoteAccessStatus>(URL, { method: "POST", body: { name: name.trim().toLowerCase() } }),
    onSuccess: (data) => (save(data), setStarting(true)),
    onError: (error) => setFull(errorText(error) === "Remote access is full for now."),
  });
  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = setTimeout(() => setResendIn((left) => left - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendIn]);

  const sendCode = useMutation({
    mutationFn: () => apiJson(`${URL}/account`, { method: "POST", body: { email: email.trim() } }),
    onSuccess: () => (setCode(""), setCodeSent(true), setResendIn(60)),
  });
  const verify = useMutation({
    mutationFn: () => apiJson(`${URL}/account`, { method: "PUT", body: { email: email.trim(), code } }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: REMOTE_ACCESS_KEY }),
  });
  const restart = useMutation({ mutationFn: () => apiJson<RemoteAccessStatus>(URL, { method: "PUT" }), onSuccess: save });
  const disable = useMutation({ mutationFn: () => apiJson<RemoteAccessStatus>(URL, { method: "DELETE" }), onSuccess: (data) => (save(data), setTurningOff(false)) });
  const apps = useMutation({ mutationFn: (ids: string[]) => apiJson<RemoteAccessStatus>(URL, { method: "PATCH", body: { apps: ids } }), onSuccess: save });

  const data = status.data;
  const account = data?.account ?? null;
  // The address the relay took back is the first one to offer again.
  const releasedName = data?.released?.name;
  useEffect(() => {
    if (releasedName) setName((typed) => typed || releasedName);
  }, [releasedName]);
  const view = full
    ? "full"
    : !data?.enabled
      ? !data?.account && data
        ? codeSent
          ? "code"
          : "signin"
        : data?.account?.status === "expired"
          ? "ended"
          : "setup"
      : turningOff
        ? "turnoff"
        : account?.status === "expired"
          ? "paused"
          : data.connected
            ? "on"
            : starting
              ? "connecting"
              : "error";
  useEffect(() => {
    if (data?.connected) setStarting(false);
  }, [data?.connected]);

  const close = () => onOpenChange(false);
  const enabledApps = (data?.apps ?? []).filter((app) => app.enabled).map((app) => app.appId);
  const nameOk = check?.available && check.name === name.trim().toLowerCase();

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-[640px]">
        {view === "signin" ? (
          <>
            <DialogHeader className="flex-row items-center gap-3.5 pr-10">
              <HomeioIcon name="language" size={56} />
              <span className="flex flex-col gap-1">
                <span className="flex items-center gap-2.5">
                  <DialogTitle>Remote access</DialogTitle>
                  <span className={cn(TAG, "bg-ok-soft text-ok-ink")}>Free for 30 days</span>
                </span>
                <DialogDescription>Your own address, like yourname.homeio.me. It needs a homeio.me account: you sign in with a code sent by email, no password.</DialogDescription>
              </span>
            </DialogHeader>
            <label className="flex flex-col gap-2 text-[14px] font-extrabold">
              Email
              <input
                type="email"
                autoComplete="email"
                autoFocus
                className="h-12 rounded-[14px] border-2 border-accent-fill bg-surface px-4 text-[15px] font-semibold outline-none"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <ul className={LIST}>
              {(
                [
                  ["router", "Your router stays closed", "homeio calls out to the relay; nothing comes in uninvited"],
                  ["category-security", "Behind your sign-in", "homeio asks for your password, and so does every app unless you decide otherwise"],
                ] as const
              ).map(([icon, title, hint]) => (
                <li key={title} className={ITEM}>
                  <HomeioIcon name={icon} size={32} />
                  <span className="flex min-w-0 grow flex-col">
                    <span className="text-[15px] font-extrabold">{title}</span>
                    <span className="text-[13px] font-semibold text-fg-2">{hint}</span>
                  </span>
                </li>
              ))}
            </ul>
            <span className="text-[13px] font-semibold text-fg-2">
              After the trial, {price}. No card until then. By continuing you accept the homeio.me{" "}
              <a href="https://homeio.me/terms" target="_blank" rel="noreferrer" className="text-link hover:underline">terms</a> and{" "}
              <a href="https://homeio.me/privacy" target="_blank" rel="noreferrer" className="text-link hover:underline">privacy policy</a>.
            </span>
            {sendCode.error ? <Notice tone="bad">{errorText(sendCode.error)}</Notice> : null}
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="grow" />
              <button type="button" className={SECONDARY_BUTTON} onClick={close}>Cancel</button>
              <button
                type="button"
                className={PRIMARY_BUTTON}
                disabled={!/^\S+@\S+\.\S+$/.test(email.trim()) || sendCode.isPending}
                onClick={() => sendCode.mutate()}
              >
                {sendCode.isPending ? "Sending…" : "Email me a code"}
              </button>
            </div>
          </>
        ) : null}

        {view === "code" ? (
          <>
            <DialogHeader className="flex-row items-center gap-3.5 pr-10">
              <HomeioIcon name="language" size={56} />
              <span className="flex flex-col gap-1">
                <DialogTitle>Check your email</DialogTitle>
                <DialogDescription>Type the 6-digit code we sent to {email.trim()}.</DialogDescription>
              </span>
            </DialogHeader>
            <label className="relative flex w-fit gap-2.5" aria-label="6-digit code">
              {Array.from({ length: 6 }, (_, i) => (
                <span
                  key={i}
                  aria-hidden
                  className={cn(
                    "flex h-16 w-14 items-center justify-center rounded-[14px] bg-surface text-[28px] font-extrabold",
                    i === Math.min(code.length, 5) ? "border-2 border-accent-fill" : "border border-line",
                  )}
                >
                  {code[i] ?? ""}
                </span>
              ))}
              <input
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                className="absolute inset-0 opacity-0"
              />
            </label>
            <span className="flex flex-wrap items-center gap-1.5 text-[13px] font-semibold text-fg-2">
              No email? Check spam, or{" "}
              {resendIn > 0 ? (
                <span>resend in 0:{String(resendIn).padStart(2, "0")}</span>
              ) : (
                <button type="button" className="font-bold text-link hover:underline" onClick={() => sendCode.mutate()}>resend it</button>
              )}
              <span aria-hidden>·</span>
              <button type="button" className="font-bold text-link hover:underline" onClick={() => setCodeSent(false)}>Use another email</button>
            </span>
            {verify.error || sendCode.error ? <Notice tone="bad">{errorText(verify.error ?? sendCode.error)}</Notice> : null}
            <div className="flex items-center gap-2.5">
              <button type="button" className={SECONDARY_BUTTON} onClick={() => setCodeSent(false)}>Back</button>
              <span className="grow" />
              <button type="button" className={PRIMARY_BUTTON} disabled={code.length !== 6 || verify.isPending} onClick={() => verify.mutate()}>
                {verify.isPending ? "Checking…" : "Verify"}
              </button>
            </div>
          </>
        ) : null}

        {view === "setup" ? (
          <>
            <DialogHeader className="flex-row items-center gap-3.5 pr-10">
              <HomeioIcon name="language" size={56} />
              <span className="flex flex-col gap-1">
                <span className="flex items-center gap-2.5"><DialogTitle>Remote access</DialogTitle><PlanTag account={account} /></span>
                <DialogDescription>
                  {data?.released
                    ? `${account?.status === "active" ? "Your plan is active, but " : ""}${data.released.domain} was released on ${dateOf(data.released.at)}. Choose an address to open Homeio from outside again.`
                    : "Open homeio from anywhere at your own address. No port to open."}
                </DialogDescription>
              </span>
            </DialogHeader>
            <label className="flex flex-col gap-2 text-[14px] font-extrabold">
              Your address
              <span className="flex h-12 items-center gap-2.5 rounded-[14px] border border-line bg-surface px-4 focus-within:border-accent-fill">
                <input
                  className="w-0 min-w-[3ch] bg-transparent font-mono text-[15px] font-semibold outline-none"
                  style={{ width: `${Math.max(3, name.length + 1)}ch` }}
                  value={name}
                  maxLength={20}
                  autoFocus
                  spellCheck={false}
                  aria-label="Your address"
                  onChange={(event) => setName(event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
                />
                <span className="grow font-mono text-[14px] font-medium text-fg-2">.homeio.me</span>
                {check && check.name === name.trim().toLowerCase() ? (
                  <span className={cn(TAG, "h-[26px]", check.available ? "bg-ok-soft text-ok-ink" : "bg-danger-soft text-danger-ink")}>
                    {check.available ? "Available" : check.reason === "taken" ? "Taken" : check.reason === "reserved" ? "Reserved" : "Not allowed"}
                  </span>
                ) : null}
              </span>
              <span className="text-[13px] font-semibold text-fg-2">Letters, digits and dashes. To change it later, turn remote access off and on again.</span>
            </label>
            <ul className={LIST}>
              {(data?.released?.apps.length
                ? ([["router", "Your settings stay here", `${listOf(data.released.apps)} ${data.released.apps.length > 1 ? "open" : "opens"} from outside again`]] as const)
                : ([
                  ["router", "Your router stays closed", "homeio calls out to the relay; nothing comes in uninvited"],
                  ["secret-key", "Only this server can read the pages", "The certificate stays here. The relay sees the address, not what you open"],
                  ["category-security", "Behind your sign-in", "homeio asks for your password, and so does every app unless you decide otherwise"],
                ] as const)
              ).map(([icon, title, hint]) => (
                <li key={title} className={ITEM}>
                  <HomeioIcon name={icon} size={32} />
                  <span className="flex min-w-0 grow flex-col">
                    <span className="text-[15px] font-extrabold">{title}</span>
                    <span className="text-[13px] font-semibold text-fg-2">{hint}</span>
                  </span>
                </li>
              ))}
            </ul>
            {!twoFactorOn ? (
              <div className="flex gap-3 rounded-[18px] bg-warn-soft px-4 py-3.5 text-[13px] leading-[1.45] font-semibold text-warn-ink">
                <span className="text-[18px] font-black">!</span>
                <span className="flex grow flex-col gap-0.5">
                  <span className="text-[15px] font-extrabold">Two-factor is off</span>
                  <span>Anyone who finds your address can try your password. Turn on two-factor first.</span>
                </span>
                <button type="button" className="h-8 shrink-0 self-center rounded-full bg-surface px-3.5 text-[13px] font-extrabold" onClick={onTurnOnTwoFactor}>
                  Turn on two-factor
                </button>
              </div>
            ) : null}
            {enable.error && !full ? <Notice tone="bad">{errorText(enable.error)}</Notice> : null}
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="grow text-[13px] font-semibold text-fg-2">
                {account ? `Signed in to homeio.me as ${account.email}.` : `Needs a homeio.me account: free for 30 days, then ${price}.`}
              </span>
              <button type="button" className={SECONDARY_BUTTON} onClick={close}>{data?.released ? "Close" : "Cancel"}</button>
              <button type="button" className={PRIMARY_BUTTON} disabled={!nameOk || enable.isPending} onClick={() => enable.mutate()}>
                {enable.isPending ? "Turning on…" : "Turn on"}
              </button>
            </div>
          </>
        ) : null}

        {view === "connecting" && data ? (
          <>
            <DialogHeader className="flex-row items-center gap-3.5 pr-10">
              <HomeioIcon name="language" size={56} />
              <span className="flex flex-col gap-1">
                <DialogTitle>Turning on remote access</DialogTitle>
                <DialogDescription className="font-mono">{data.domain}</DialogDescription>
              </span>
            </DialogHeader>
            <ol className={LIST}>
              <Step state="done" title="Address reserved" hint={`${data.domain} and every app under it`} />
              <Step state="busy" title="Certificate issued" hint="Let's Encrypt · kept on this server, renewed for you" />
              <Step state="todo" title="Connecting to the relay" hint="Checking that the address opens from outside" />
            </ol>
            <div className="flex items-center gap-2.5">
              <span className="grow text-[13px] font-semibold text-fg-2">About a minute. You can close this, it carries on.</span>
              <button type="button" className={SECONDARY_BUTTON} onClick={close}>Close</button>
            </div>
          </>
        ) : null}

        {view === "on" && data ? (
          <>
            <DialogHeader className="flex-row items-center gap-3.5 pr-10">
              <HomeioIcon name="language" size={56} />
              <span className="flex flex-col gap-1">
                <span className="flex flex-wrap items-center gap-2.5">
                  <DialogTitle>Remote access</DialogTitle>
                  <span className={cn(TAG, "bg-ok-soft text-ok-ink")}><span className="size-2 rounded-full bg-[#22C55E]" />Connected</span>
                  <PlanTag account={account} />
                </span>
                <DialogDescription>Open homeio at this address from any browser or the Homeio app.</DialogDescription>
              </span>
            </DialogHeader>
            {account?.status === "trial" ? (
              <div className="flex items-center gap-3 rounded-[18px] bg-accent-soft px-4 py-3.5 text-[13px] leading-[1.45] font-semibold">
                <span className="flex grow flex-col gap-0.5">
                  <span className="text-[15px] font-extrabold">Your free trial ends on {dateOf(account.accessUntil)}</span>
                  <span className="text-fg-2">Then {price}. Homeio stays free and open source: Premium pays for the relay.</span>
                </span>
                <a className={cn(PRIMARY_BUTTON, "inline-flex h-10 items-center self-center")} href={ACCOUNT_PAGE} target="_blank" rel="noreferrer">Choose a plan</a>
              </div>
            ) : null}
            <div className="flex items-center gap-2.5">
              <span className="flex h-12 min-w-0 grow items-center truncate rounded-[14px] border border-line px-4 font-mono text-[15px]">https://{data.domain}</span>
              <button type="button" className={SECONDARY_BUTTON} onClick={() => void copyAndTell(`https://${data.domain}`)}>Copy</button>
              <a className={cn(PRIMARY_BUTTON, "inline-flex items-center")} href={`https://${data.domain}`} target="_blank" rel="noreferrer">Open</a>
            </div>
            {data.apps.length ? (
              <div className="flex flex-col gap-2">
                <span className="text-[14px] font-extrabold">Apps you can open from outside</span>
                <ul className={LIST}>
                  {data.apps.map((app) => (
                    <li key={app.appId} className={ITEM}>
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-[11px] bg-white shadow-[0_1px_4px_rgba(0,0,0,0.14)]">
                        {app.iconUrl ? <img src={app.iconUrl} alt="" width={26} height={26} /> : null}
                      </span>
                      <span className="flex min-w-0 grow flex-col">
                        <span className="text-[15px] font-extrabold">{app.name}</span>
                        <span className={cn("truncate text-[13px] font-semibold text-fg-2", app.enabled && "font-mono")}>{app.enabled ? app.host : "Only on this network"}</span>
                      </span>
                      {app.enabled ? (
                        <span className="mr-1 flex shrink-0 items-center gap-2">
                          <button
                            type="button"
                            aria-label={`Copy the ${app.name} address`}
                            className="flex size-[34px] items-center justify-center rounded-full bg-surface-2 text-fg hover:bg-surface-3"
                            onClick={() => void copyAndTell(`https://${app.host}`)}
                          >
                            <Copy className="size-4" strokeWidth={2.4} />
                          </button>
                          <a
                            aria-label={`Open ${app.name} in a new tab`}
                            className="flex size-[34px] items-center justify-center rounded-full bg-accent-fill text-white hover:brightness-110"
                            href={`https://${app.host}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <ExternalLink className="size-4" strokeWidth={2.4} />
                          </a>
                        </span>
                      ) : null}
                      <Switch
                        aria-label={`Open ${app.name} from outside`}
                        checked={app.enabled}
                        disabled={apps.isPending}
                        onCheckedChange={(next) => apps.mutate(next ? [...enabledApps, app.appId] : enabledApps.filter((id) => id !== app.appId))}
                      />
                    </li>
                  ))}
                </ul>
                <span className="text-[13px] font-semibold text-fg-2">Each app asks for your Homeio sign-in first. If its phone app can’t connect, change that in the app’s Network page.</span>
              </div>
            ) : null}
            <div className="flex items-center gap-2.5">
              <button type="button" className={DANGER_BUTTON} onClick={() => setTurningOff(true)}>Turn off</button>
              <span className="grow" />
              <button type="button" className={SECONDARY_BUTTON} onClick={close}>Done</button>
            </div>
          </>
        ) : null}

        {view === "error" && data ? (
          <>
            <DialogHeader className="flex-row items-center gap-3.5 pr-10">
              <HomeioIcon name="language" size={56} />
              <span className="flex flex-col gap-1">
                <span className="flex items-center gap-2.5">
                  <DialogTitle>Remote access</DialogTitle>
                  <span className={cn(TAG, "bg-danger-soft text-danger-ink")}><span className="size-2 rounded-full bg-[#E5484D]" />Not connected</span>
                </span>
                <DialogDescription>{data.domain} does not open from outside. At home, nothing changes.</DialogDescription>
              </span>
            </DialogHeader>
            <div className="flex gap-3 rounded-[18px] bg-danger-soft px-4 py-3.5 text-[13px] leading-[1.45] font-semibold text-danger-ink">
              <span className="text-[18px] font-black">!</span>
              <span className="flex flex-col gap-0.5">
                <span className="text-[15px] font-extrabold">{data.error}</span>
                <span>It may be down for maintenance. homeio tries again every minute and reconnects by itself.</span>
              </span>
            </div>
            <ol className={LIST}>
              <Step state="done" title="This server is online" hint="Internet reached through the router" />
              <Step state="bad" title="Relay" hint="No answer from outside" />
            </ol>
            {restart.error ? <Notice tone="bad">{errorText(restart.error)}</Notice> : null}
            <div className="flex items-center gap-2.5">
              <button type="button" className={DANGER_BUTTON} onClick={() => setTurningOff(true)}>Turn off</button>
              <span className="grow" />
              <button type="button" className={SECONDARY_BUTTON} onClick={close}>Close</button>
              <button type="button" className={PRIMARY_BUTTON} disabled={restart.isPending} onClick={() => restart.mutate()}>
                {restart.isPending ? "Trying…" : "Try now"}
              </button>
            </div>
          </>
        ) : null}

        {view === "paused" && data && account ? (
          <>
            <DialogHeader className="flex-row items-center gap-3.5 pr-10">
              <HomeioIcon name="language" size={56} />
              <span className="flex flex-col gap-1">
                <span className="flex items-center gap-2.5">
                  <DialogTitle>Remote access</DialogTitle>
                  <span className={cn(TAG, "bg-warn-soft text-warn-ink")}><span className="size-2 rounded-full bg-[#F59E0B]" />Paused</span>
                </span>
                <DialogDescription>
                  {planEnded(account)} {data.domain} no longer opens from outside. At home, nothing changes.
                </DialogDescription>
              </span>
            </DialogHeader>
            <ul className={LIST}>
              <li className={ITEM}>
                <HomeioIcon name="secret-key" size={32} />
                <span className="flex min-w-0 grow flex-col">
                  <span className="text-[15px] font-extrabold">{data.domain} is kept for you</span>
                  <span className="text-[13px] font-semibold text-fg-2">Until {dateOf(account.nameKeptUntil)}, then the name is released</span>
                </span>
              </li>
              <li className={ITEM}>
                <HomeioIcon name="router" size={32} />
                <span className="flex min-w-0 grow flex-col">
                  <span className="text-[15px] font-extrabold">Your settings stay here</span>
                  <span className="text-[13px] font-semibold text-fg-2">
                    {enabledApps.length
                      ? `Choose a plan and ${listOf(data.apps.filter((app) => app.enabled).map((app) => app.name))} ${enabledApps.length > 1 ? "open" : "opens"} from outside again`
                      : "Choose a plan and Homeio opens from outside again"}
                  </span>
                </span>
              </li>
            </ul>
            <PriceNote price={price} />
            <div className="flex items-center gap-2.5">
              <button type="button" className={DANGER_BUTTON} onClick={() => setTurningOff(true)}>Turn off</button>
              <span className="grow" />
              <button type="button" className={SECONDARY_BUTTON} onClick={close}>Close</button>
              <a className={cn(PRIMARY_BUTTON, "inline-flex items-center")} href={ACCOUNT_PAGE} target="_blank" rel="noreferrer">Choose a plan</a>
            </div>
          </>
        ) : null}

        {view === "turnoff" && data ? (
          <>
            <DialogHeader className="flex-row items-center gap-3.5 pr-10">
              <HomeioIcon name="language" size={56} />
              <span className="flex flex-col gap-1">
                <DialogTitle>Turn off remote access?</DialogTitle>
                <DialogDescription>You give up {data.domain} now, and someone else can take it.</DialogDescription>
              </span>
            </DialogHeader>
            {account ? (
              <ul className={LIST}>
                <li className={ITEM}>
                  <HomeioIcon name="secret-key" size={32} />
                  <span className="flex min-w-0 grow flex-col">
                    <span className="text-[15px] font-extrabold">To keep the name, do not turn it off</span>
                    <span className="text-[13px] font-semibold text-fg-2">
                      {account.status === "active" ? "It stays yours as long as your plan runs" : `It is kept until ${dateOf(account.nameKeptUntil)}, and nothing is charged`}
                    </span>
                  </span>
                </li>
              </ul>
            ) : null}
            {disable.error ? <Notice tone="bad">{errorText(disable.error)}</Notice> : null}
            <div className="flex items-center justify-end gap-2.5">
              <button type="button" className={SECONDARY_BUTTON} onClick={() => setTurningOff(false)}>Cancel</button>
              <button type="button" className={DANGER_BUTTON} disabled={disable.isPending} onClick={() => disable.mutate()}>
                {disable.isPending ? "Turning off…" : "Turn off"}
              </button>
            </div>
          </>
        ) : null}

        {view === "ended" && data && account ? (
          <>
            <DialogHeader className="flex-row items-center gap-3.5 pr-10">
              <HomeioIcon name="language" size={56} />
              <span className="flex flex-col gap-1">
                <span className="flex items-center gap-2.5">
                  <DialogTitle>Remote access</DialogTitle>
                  <span className={cn(TAG, "bg-warn-soft text-warn-ink")}>{data.released ? "Off" : account.plan ? "Premium ended" : "Trial ended"}</span>
                </span>
                <DialogDescription>
                  {data.released
                    ? `${data.released.domain} was released on ${dateOf(data.released.at)}. At home, nothing changes.`
                    : `${planEnded(account)} Choose a plan to get your own address, like yourname.homeio.me.`}
                </DialogDescription>
              </span>
            </DialogHeader>
            {data.released ? (
              <ul className={LIST}>
                <li className={ITEM}>
                  <HomeioIcon name="secret-key" size={32} />
                  <span className="flex min-w-0 grow flex-col">
                    <span className="text-[15px] font-extrabold">Choose a plan, then an address</span>
                    <span className="text-[13px] font-semibold text-fg-2">You can take {data.released.name} again if nobody has it</span>
                  </span>
                </li>
              </ul>
            ) : null}
            <PriceNote price={price} />
            <div className="flex items-center justify-end gap-2.5">
              <button type="button" className={SECONDARY_BUTTON} onClick={close}>{data.released ? "Close" : "Cancel"}</button>
              <a className={cn(PRIMARY_BUTTON, "inline-flex items-center")} href={ACCOUNT_PAGE} target="_blank" rel="noreferrer">Choose a plan</a>
            </div>
          </>
        ) : null}

        {view === "full" ? (
          <>
            <DialogHeader className="flex-row items-center gap-3.5 pr-10">
              <HomeioIcon name="language" size={56} />
              <span className="flex flex-col gap-1">
                <DialogTitle>The beta is full</DialogTitle>
                <DialogDescription>Every place in the remote access beta is taken. Places open as servers leave it.</DialogDescription>
              </span>
            </DialogHeader>
            <ul className={LIST}>
              <li className={ITEM}>
                <HomeioIcon name="tailscale" size={32} />
                <span className="flex min-w-0 grow flex-col">
                  <span className="text-[15px] font-extrabold">Tailscale works today</span>
                  <span className="text-[13px] font-semibold text-fg-2">Free, for you and your devices. Set up here in Network</span>
                </span>
                <button type="button" className="h-8 shrink-0 rounded-full bg-surface-2 px-3.5 text-[13px] font-extrabold" onClick={onSetUpTailscale}>Set up</button>
              </li>
            </ul>
            <div className="flex items-center gap-2.5">
              <span className="grow text-[13px] font-semibold text-fg-2">Try again in a few days.</span>
              <button type="button" className={SECONDARY_BUTTON} onClick={close}>Close</button>
            </div>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
