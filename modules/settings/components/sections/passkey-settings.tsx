"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/browser";
import { Card, Notice, Row, RowButton, Field, FIELD, PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/modules/settings/components/settings-parts";
import { parsePasskeyOrigin, type PasskeyList, type PasskeySummary } from "@/lib/shared/contracts/passkeys";
import { queryKeys } from "@/lib/shared/query-keys";

async function request<T>(body?: object): Promise<T> {
  const result = await fetch("/api/v1/auth/passkeys", {
    cache: "no-store",
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const json = await result.json();
  if (!result.ok) throw new Error(json.error ?? "Passkey request failed");
  return json.data as T;
}

export function PasskeySettings({ enabled, demo }: { enabled: boolean; demo: boolean }) {
  const query = useQuery<PasskeyList>({ queryKey: queryKeys.passkeys, queryFn: () => request<PasskeyList>(), enabled: !demo });
  const [origin, setOrigin] = useState<string | null>(null);
  const [browserSupportsPasskeys, setBrowserSupportsPasskeys] = useState(false);
  const [action, setAction] = useState<"add" | PasskeySummary | null>(null);
  const [label, setLabel] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setOrigin(window.isSecureContext ? parsePasskeyOrigin(window.location.origin)?.origin ?? null : null);
    setBrowserSupportsPasskeys(window.isSecureContext && typeof window.PublicKeyCredential !== "undefined");
  }, []);

  function reset() { setAction(null); setPassword(""); setCode(""); setLabel(""); }
  async function submit() {
    if (!origin || !enabled || busy) return;
    setBusy(true); setError("");
    try {
      if (action === "add") {
        const { startRegistration } = await import("@simplewebauthn/browser");
        const optionsJSON = await request<PublicKeyCredentialCreationOptionsJSON>({ action: "options", password, code, label, origin });
        setPassword(""); setCode("");
        const response = await startRegistration({ optionsJSON });
        await request<PasskeyList>({ action: "verify", response });
      } else if (action) await request<PasskeyList>({ action: "remove", id: action.id, password, code });
      reset(); await query.refetch();
    } catch (reason) {
      setError(reason instanceof Error && reason.name === "NotAllowedError"
        ? "Registration was cancelled. Your authenticator is still available."
        : reason instanceof Error ? reason.message : "Passkey request failed");
    } finally { setPassword(""); setCode(""); setBusy(false); }
  }
  const canManage = enabled && !demo && !!origin && !!query.data && !query.isError;
  const ready = canManage && browserSupportsPasskeys;
  const keys = query.data?.keys ?? [];
  return <Card title="Passkeys">
    <p className="text-sm">Use your device PIN, fingerprint or security key instead of the authenticator code after entering your password. Keep your authenticator and backup codes.</p>
    {!enabled ? <Notice tone="info">Enable authenticator two-factor first.</Notice> : null}
    {query.isError ? <Notice tone="bad">Could not load passkeys. Try reopening Settings.</Notice> : null}
    {enabled && !demo && !origin ? <Notice tone="info">Open Homeio using your trusted HTTPS address to add or remove passkeys. Plain HTTP and IP addresses are not supported.</Notice> : null}
    {enabled && origin && !browserSupportsPasskeys ? <Notice tone="info">This browser does not support passkeys. You can still remove an existing passkey or use your authenticator.</Notice> : null}
    {origin && enabled ? <Row icon="secret-key" label="This address" hint={origin}><span className="text-xs font-semibold text-fg-2">{keys.some(key => key.origin === origin) ? "Passkey available" : "Not registered"}</span></Row> : null}
    {keys.map(key => <Row key={key.id} icon="secret-key" label={key.label} hint={key.origin}>
      <RowButton disabled={!canManage || busy} onClick={() => { reset(); setAction(key); setError(""); }}>Remove</RowButton>
    </Row>)}
    <Row icon="secret-key" label="Add a passkey"><RowButton disabled={!ready || busy || keys.length >= 10} onClick={() => { reset(); setAction("add"); setError(""); }}>Add</RowButton></Row>
    {keys.length >= 10 ? <Notice tone="info">Remove a passkey before adding another.</Notice> : null}
    {action ? <form className="space-y-3" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {action === "add" ? <>
        <Notice tone="info">Register a passkey for {origin}. Only add it if this is the address you intend to trust.</Notice>
        <Field label="Device name"><input className={FIELD} required maxLength={80} value={label} onChange={e => setLabel(e.target.value)} /></Field>
      </> : <p className="text-sm">Remove {action.label}? This won&apos;t sign out devices that are already signed in.</p>}
      <Field label="Current password"><input className={FIELD} required type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} /></Field>
      <Field label="Fresh authenticator code"><input className={FIELD} required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={e => setCode(e.target.value)} /></Field>
      <div className="flex gap-2"><button type="button" className={SECONDARY_BUTTON} disabled={busy} onClick={reset}>Cancel</button>
        <button type="submit" className={PRIMARY_BUTTON} disabled={busy || !password || !/^\d{6}$/.test(code) || (action === "add" && !label.trim())}>{busy ? "Working…" : action === "add" ? "Register passkey" : "Remove passkey"}</button></div>
    </form> : null}
    {error ? <Notice tone="bad">{error}</Notice> : null}
  </Card>;
}
