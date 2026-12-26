"use client";

import { copyText } from "@/lib/client/copy-text";
import { Check, Loader2 } from "@/components/icons/platform-icons";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { useAppAccess, type AppRoute } from "@/modules/apps/components/app-window/app-access";
import type { AppWindowData } from "@/modules/apps/components/app-window/app-window-model";
import { CARD, GLYPHS } from "@/modules/apps/components/app-window/app-window-parts";
import { useState } from "react";

const TINT: Record<AppRoute["id"], string> = { remote: "#7C3AED", home: "#1A66E0", tailscale: "#1C1E25", public: "#F38020" };
const ICON: Record<AppRoute["id"], string> = { remote: GLYPHS.globe, home: GLYPHS.home, tailscale: GLYPHS.globe, public: GLYPHS.cloud };

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label="Copy address"
      onClick={() => {
        void copyText(text).then((ok) => {
          setCopied(ok);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      className="flex size-8 shrink-0 items-center justify-center rounded-[10px] text-fg-2 hover:bg-hover hover:text-fg"
    >
      {copied ? (
        <Check className="size-4 text-ok-ink" />
      ) : (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d={GLYPHS.copy} />
        </svg>
      )}
    </button>
  );
}

function RouteCard({ route, pending, onToggle }: { route: AppRoute; pending: boolean; onToggle: (on: boolean) => void }) {
  return (
    <article
      aria-label={route.name}
      className={cn(CARD, "flex min-w-0 flex-col gap-2.5 border-2 px-[18px] py-4", (route.id === "public" || route.id === "remote") && route.on ? "border-accent-fill" : "border-transparent")}
    >
      <div className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-[13px] text-white" style={{ background: TINT[route.id] }}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d={ICON[route.id]} />
          </svg>
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-base font-extrabold">{route.name}</span>
          <span className="truncate text-[12.5px] font-semibold text-fg-2">{route.who}</span>
        </span>
        {pending ? <Loader2 className="size-4 animate-spin text-fg-3" /> : null}
        <Switch
          checked={route.on}
          disabled={!route.canToggle || pending}
          onCheckedChange={onToggle}
          aria-label={route.name}
        />
      </div>
      <div className="flex h-[42px] items-center gap-2 rounded-[14px] bg-bg pr-1.5 pl-3">
        <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{route.url ?? "—"}</span>
        {route.url ? <CopyButton text={route.url} /> : null}
      </div>
      <span
        className={cn(
          "flex items-center gap-1.5 text-[12.5px] font-bold",
          route.noteTone === "ok" ? "text-ok-ink" : route.noteTone === "warn" ? "text-warn-ink" : "text-fg-2",
        )}
      >
        <span className={cn("size-[7px] rounded-full", route.noteTone === "warn" ? "bg-warn" : route.on ? "bg-[#22C55E]" : "bg-fg-3")} />
        {route.note}
      </span>
    </article>
  );
}

function PublicAddress({
  access,
}: {
  access: ReturnType<typeof useAppAccess>;
}) {
  const exposure = access.exposure;
  const [name, setName] = useState(exposure?.subdomain ?? "");
  if (!exposure) return null;
  const changed = name.trim() && name.trim() !== exposure.subdomain;

  return (
    <section aria-label="Public address" className={cn(CARD, "flex flex-col gap-3 px-[18px] py-4")}>
      <h2 className="text-base font-extrabold">Public address</h2>
      <div className="grid grid-cols-[1fr_24px_1.3fr] items-end gap-2">
        <label className="flex min-w-0 flex-col gap-[5px] text-[13px] font-bold">
          Name
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="h-11 rounded-[14px] border-2 border-accent-fill bg-surface px-3.5 text-[15px] font-semibold text-fg outline-none"
          />
        </label>
        <span className="flex h-11 items-center justify-center text-lg font-extrabold text-fg-3">.</span>
        <label className="flex min-w-0 flex-col gap-[5px] text-[13px] font-bold">
          Domain
          <select disabled className="h-11 rounded-[14px] border border-line-strong bg-surface px-3 text-[15px] font-semibold text-fg disabled:opacity-100">
            <option>{access.domain} · Cloudflare</option>
          </select>
        </label>
      </div>
      {changed ? (
        <button
          type="button"
          disabled={access.saving}
          onClick={() => access.setPublic(true, name.trim())}
          className="h-10 self-start rounded-full bg-accent-fill px-4 text-sm font-extrabold text-white hover:brightness-110 disabled:opacity-50"
        >
          {exposure.exposed ? "Use this address" : "Turn on with this address"}
        </button>
      ) : null}
      {[
        { k: "Through", hint: "No port opened on your router", v: "Cloudflare Tunnel", ok: false },
        { k: "HTTPS certificate", hint: "Issued and renewed by Cloudflare", v: exposure.exposed ? "Valid" : "When it’s on", ok: exposure.exposed },
      ].map((row) => (
        <div key={row.k} className="flex min-h-11 items-center gap-3 border-t border-line pt-2">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="text-[14.5px] font-bold">{row.k}</span>
            <span className="text-[12.5px] font-medium text-fg-2">{row.hint}</span>
          </span>
          <span className={cn("text-[13.5px] font-extrabold", row.ok && "text-ok-ink")}>{row.v}</span>
        </div>
      ))}
      <div className="flex min-h-11 items-center gap-3 border-t border-line pt-2">
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-[14.5px] font-bold">Rate limit</span>
          <span className="text-[12.5px] font-medium text-fg-2">Slows down password guessing</span>
        </span>
        <select
          aria-label="Rate limit"
          disabled={access.saving}
          value={exposure.rateLimit ?? ""}
          onChange={(event) => access.setProtection({ rateLimit: event.target.value ? Number(event.target.value) : null })}
          className="h-9 rounded-[12px] border border-line-strong bg-surface px-2.5 text-[13.5px] font-extrabold text-fg"
        >
          <option value="">No limit</option>
          {[10, 30, 60, 120, 300].map((value) => (
            <option key={value} value={value}>
              {value} a minute
            </option>
          ))}
          {exposure.rateLimit && ![10, 30, 60, 120, 300].includes(exposure.rateLimit) ? (
            <option value={exposure.rateLimit}>{exposure.rateLimit} a minute</option>
          ) : null}
        </select>
      </div>
    </section>
  );
}

/** "Who can open it from the internet" on the board. Signing in goes through Homeio. */
function WhoCanOpen({
  title,
  appName,
  value,
  disabled,
  onChange,
  anyoneNote = "",
}: {
  title: string;
  appName: string;
  value: "anyone" | "signed-in";
  disabled: boolean;
  onChange: (next: "anyone" | "signed-in") => void;
  anyoneNote?: string;
}) {
  const options = [
    { id: "signed-in" as const, k: "People signed in to Homeio", hint: `Homeio asks for a sign-in before ${appName} opens` },
    { id: "anyone" as const, k: "Anyone with the address", hint: `${anyoneNote}${appName} still asks for its own password, if it has one` },
  ];
  return (
    <section aria-label={title} className={cn(CARD, "flex flex-col gap-2.5 px-[18px] py-4")}>
      <h2 className="text-base font-extrabold">{title}</h2>
      <div role="radiogroup" aria-label={title} className="flex flex-col gap-2">
        {options.map((option) => {
          const checked = value === option.id;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={checked}
              disabled={disabled}
              onClick={() => !checked && onChange(option.id)}
              className={cn(
                "flex items-center gap-3 rounded-[16px] border-2 px-3.5 py-3 text-left transition-colors disabled:opacity-60",
                checked ? "border-accent-fill bg-accent-soft" : "border-transparent bg-bg hover:bg-hover",
              )}
            >
              <span
                aria-hidden
                className={cn("size-5 shrink-0 rounded-full bg-surface", checked ? "border-[6px] border-accent-fill" : "border-2 border-line-strong")}
              />
              <span className="flex min-w-0 flex-col">
                <span className="text-[14.5px] font-bold">{option.k}</span>
                <span className="text-[12.5px] font-medium text-fg-2">{option.hint}</span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

export function AppNetworkTab({ data }: { data: AppWindowData }) {
  const access = useAppAccess({ appId: data.appId, port: data.port, localUrl: data.localUrl });
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-[22px]">
      <div className="flex flex-col gap-0.5">
        <span className="text-[13px] font-bold text-fg-2">
          {data.port ? `${data.name} answers on port ${data.port}` : `${data.name} has no web page`}
        </span>
        <h1 className="text-[30px] leading-tight font-extrabold tracking-[-0.02em]">Network and access</h1>
      </div>
      <div className="grid grid-cols-1 gap-3 @3xl/app:grid-cols-2 @6xl/app:grid-cols-4">
        {access.routes.map((route) => (
          <RouteCard
            key={route.id}
            route={route}
            pending={route.id === "remote" ? access.remoteSaving : route.id === "public" && access.saving}
            onToggle={(on) => (route.id === "remote" ? access.setRemote(on) : access.setPublic(on))}
          />
        ))}
      </div>
      {access.saveError ? (
        <p role="alert" className="rounded-[16px] bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink">
          {access.saveError}
        </p>
      ) : null}
      {access.remoteRule ? (
        <WhoCanOpen
          title="Who can open it through homeio.me"
          appName={data.name}
          value={access.remoteRule}
          disabled={access.remoteSaving}
          onChange={access.setRemoteRule}
          anyoneNote="For phone apps that can’t show the Homeio sign-in. "
        />
      ) : null}
      {access.tunnelReady ? (
        <div className="grid grid-cols-1 items-start gap-3 @3xl/app:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <PublicAddress key={access.exposure?.subdomain ?? "none"} access={access} />
          {access.exposure ? (
            <WhoCanOpen
              title="Who can open it from the internet"
              appName={data.name}
              value={access.exposure.access}
              disabled={access.saving}
              onChange={(next) => access.setProtection({ access: next })}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
