"use client";

import { Search } from "@/components/icons/platform-icons";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { WeatherLocation } from "@/lib/desktop/appearance";
import { cn } from "@/lib/utils";
import { FIELD, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/modules/settings/components/settings-parts";
import { resolveCityAndCountry } from "@/modules/system/hooks/useUserLocation";
import { type FormEvent, useState } from "react";

type GeocodingResult = {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  admin1?: string;
  country?: string;
  country_code?: string;
};

/** "Algiers, DZ"; coordinates when the place has no name. */
export function describeWeatherLocation(value: WeatherLocation | null) {
  if (!value) return null;
  return [value.city, value.country].filter(Boolean).join(", ") || `${value.latitude.toFixed(2)}, ${value.longitude.toFixed(2)}`;
}

async function searchCities(name: string): Promise<GeocodingResult[]> {
  const params = new URLSearchParams({ name, count: "6", language: "en", format: "json" });
  const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${params.toString()}`);
  if (!res.ok) throw new Error("search failed");
  const json = (await res.json()) as { results?: GeocodingResult[] };
  return json.results ?? [];
}

function toLocation(result: GeocodingResult): WeatherLocation {
  return {
    latitude: result.latitude,
    longitude: result.longitude,
    city: result.name,
    country: result.country_code?.toUpperCase() ?? result.country,
  };
}

function coords(value: { latitude: number; longitude: number }) {
  return `${value.latitude.toFixed(2)}, ${value.longitude.toFixed(2)}`.replace(/-/g, "−");
}

export function WeatherLocationDialog({
  value,
  open,
  onOpenChange,
  onSave,
}: {
  value: WeatherLocation | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (value: WeatherLocation | null) => void;
}) {
  const [query, setQuery] = useState(value?.city ?? "");
  const [results, setResults] = useState<GeocodingResult[]>([]);
  const [draft, setDraft] = useState<WeatherLocation | null>(value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function runSearch(event: FormEvent) {
    event.preventDefault();
    const name = query.trim();
    if (name.length < 2) return;
    setBusy(true);
    setError(null);
    try {
      const found = await searchCities(name);
      setResults(found);
      if (found.length > 0) setDraft(toLocation(found[0]));
      else setError("No city found with that name.");
    } catch {
      setResults([]);
      setError("Couldn’t reach the city search. Check the internet connection.");
    } finally {
      setBusy(false);
    }
  }

  function useBrowserLocation() {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setError("This browser can’t share where it is. Search for a city instead.");
      return;
    }
    setBusy(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const here = { latitude: position.coords.latitude, longitude: position.coords.longitude };
        const place = await resolveCityAndCountry(here);
        setResults([]);
        setDraft({ ...here, ...place });
        setBusy(false);
      },
      () => {
        setError("The browser refused to share where it is (it needs HTTPS or localhost). Search for a city instead.");
        setBusy(false);
      },
      { enableHighAccuracy: false, timeout: 10_000 },
    );
  }

  function save(next: WeatherLocation | null) {
    onSave(next);
    onOpenChange(false);
  }

  const picked = (result: GeocodingResult) =>
    draft !== null && draft.latitude === result.latitude && draft.longitude === result.longitude;
  // A place found from the browser, or the saved one, isn't in the search results.
  const draftOutsideResults = draft !== null && !results.some(picked);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Weather location</DialogTitle>
          <DialogDescription>One place for the whole server. Every browser shows its weather, without asking for a location.</DialogDescription>
        </DialogHeader>
        <form onSubmit={runSearch} className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-4 size-[18px] -translate-y-1/2 text-fg-2" aria-hidden="true" />
          <input
            autoFocus
            type="search"
            aria-label="Search a city"
            placeholder="Search a city"
            className={cn(FIELD, "pr-28 pl-11")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <button
            type="submit"
            disabled={busy || query.trim().length < 2}
            className="absolute top-1/2 right-1.5 h-[38px] -translate-y-1/2 rounded-full bg-accent-fill px-4 text-sm font-extrabold text-white disabled:opacity-50"
          >
            Search
          </button>
        </form>
        {results.length > 0 || draftOutsideResults ? (
          <div role="radiogroup" aria-label="Places" className="flex flex-col rounded-[18px] bg-surface-2 px-1.5 py-1">
            {draftOutsideResults && draft ? (
              <label className="flex min-h-[54px] items-center gap-3 rounded-[14px] bg-accent-soft px-2.5">
                <input type="radio" name="place" checked readOnly className="accent-[var(--accent)]" />
                <span className="flex flex-1 flex-col">
                  <span className="text-[15px] font-extrabold">{describeWeatherLocation(draft)}</span>
                  <span className="text-[13px] font-semibold text-fg-2">{value && draft === value ? "Saved now" : "Where this browser is"}</span>
                </span>
                <span className="font-mono text-xs text-fg-2">{coords(draft)}</span>
              </label>
            ) : null}
            {results.map((result) => (
              <label
                key={result.id}
                className={cn("flex min-h-[54px] cursor-pointer items-center gap-3 rounded-[14px] px-2.5", picked(result) && "bg-accent-soft")}
              >
                <input
                  type="radio"
                  name="place"
                  checked={picked(result)}
                  onChange={() => setDraft(toLocation(result))}
                  className="accent-[var(--accent)]"
                />
                <span className="flex flex-1 flex-col">
                  <span className="text-[15px] font-extrabold">{result.name}</span>
                  <span className="text-[13px] font-semibold text-fg-2">{[result.admin1, result.country].filter(Boolean).join(", ")}</span>
                </span>
                <span className="font-mono text-xs text-fg-2">{coords(result)}</span>
              </label>
            ))}
          </div>
        ) : null}
        <button type="button" className={cn(SECONDARY_BUTTON, "self-start")} disabled={busy} onClick={useBrowserLocation}>
          Use where this browser is
        </button>
        {error ? <Notice>{error}</Notice> : null}
        <p className="text-[13px] font-semibold text-fg-2">Weather and city search from Open-Meteo, no account.</p>
        <DialogFooter>
          {value ? (
            <button type="button" className="mr-auto text-[15px] font-extrabold text-link hover:underline" onClick={() => save(null)}>
              Let each browser ask
            </button>
          ) : null}
          <button type="button" className={SECONDARY_BUTTON} onClick={() => onOpenChange(false)}>
            Cancel
          </button>
          <button type="button" className={PRIMARY_BUTTON} disabled={busy || !draft || draft === value} onClick={() => save(draft)}>
            Save
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
