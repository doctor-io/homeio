import { throwIfElevationRequired } from "@/modules/auth/elevation/elevation-error";

/** fetch + JSON for the Settings dialogs: `{ data }` back, or the server's `error` thrown. */
export async function apiJson<T>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const response = await fetch(url, {
    method: init?.method ?? "GET",
    cache: "no-store",
    ...(init?.body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) }),
  });
  if (!response.ok) {
    const failure = await throwIfElevationRequired(response);
    throw new Error(failure.error ?? "That didn’t work.");
  }
  const json = (await response.json().catch(() => ({}))) as { data?: T; error?: string };
  return json.data as T;
}
