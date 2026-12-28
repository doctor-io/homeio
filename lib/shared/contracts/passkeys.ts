/** The RP is exactly the DNS name in a browser's HTTPS origin, not a forwarded
 * host header. An explicit registration at that address opts the account in. */
export function parsePasskeyOrigin(raw: string | null | undefined) {
  if (!raw || raw.length > 512) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.origin !== raw ||
        !url.hostname.includes(".") || url.hostname.endsWith(".") ||
        /^\d+(?:\.\d+){3}$/.test(url.hostname) ||
        !/^[a-z0-9.-]+$/.test(url.hostname)) return null;
    return { origin: url.origin, rpID: url.hostname };
  } catch { return null; }
}

export type PasskeySummary = {
  id: string;
  label: string;
  origin: string;
  createdAt: string;
};

export type PasskeyList = { keys: PasskeySummary[] };
