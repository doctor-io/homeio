"use client";

import {
  ChevronLeftIcon,
  ChevronRight,
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Sun,
} from "@/components/icons/platform-icons";
import { useDesktopPreferences } from "@/hooks/useDesktopPreferences";
import { formatShortTime } from "@/lib/desktop/clock-format";
import { cn } from "@/lib/utils";
import { useCurrentWeather } from "@/modules/system/hooks/useCurrentWeather";
import { useEffect, useMemo, useState } from "react";

// "Click the date: calendar and weather" from the canvas. Opens above the
// clock in the taskbar's right island.

function WeatherGlyph({ code, className }: { code: number | null; className?: string }) {
  const props = { className: cn("shrink-0", className), "aria-hidden": true } as const;
  if (code === null) return <Cloud {...props} />;
  if (code === 0 || code === 1) return <Sun {...props} />;
  if (code === 2) return <CloudSun {...props} />;
  if (code === 45 || code === 48) return <CloudFog {...props} />;
  if (code >= 51 && code <= 57) return <CloudDrizzle {...props} />;
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return <CloudRain {...props} />;
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return <CloudSnow {...props} />;
  if (code >= 95) return <CloudLightning {...props} />;
  return <Cloud {...props} />;
}

function degrees(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? `${Math.round(value)}°` : "--";
}

function monthGrid(month: Date) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  // Monday first, like the canvas.
  const leading = (first.getDay() + 6) % 7;
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  return [
    ...Array.from({ length: leading }, () => null),
    ...Array.from({ length: days }, (_, index) => new Date(month.getFullYear(), month.getMonth(), index + 1)),
  ];
}

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

export function CalendarWeatherPanel({
  className,
  state = "open",
  onSetLocation,
}: {
  className?: string;
  /** Opens Settings › General, where the server-wide location is chosen. */
  onSetLocation?: () => void;
  /** For the open and close animation, which has to live on this element:
   *  an animated parent would cut the panel's backdrop blur. */
  state?: "open" | "closed";
}) {
  const { data: weather, isError, hasLocation, locationPending } = useCurrentWeather();
  // Why there is no weather; nothing while it is still on its way.
  const problem = weather ? null : isError ? "failed" : !hasLocation && !locationPending ? "no-location" : null;
  const [now, setNow] = useState(() => new Date());
  const { timeFormat } = useDesktopPreferences().preferences;
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const cells = useMemo(() => monthGrid(month), [month]);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = now.toDateString();
  const forecast = weather?.dailyForecast.slice(1, 7) ?? [];

  return (
    <section
      role="dialog"
      aria-label="Calendar and weather"
      data-state={state}
      className={cn(
        "homeio-anim-pop",
        "flex w-[420px] flex-col gap-3.5 rounded-[28px] border border-window-edge bg-window-glass p-5 text-fg shadow-[var(--shadow-window)] backdrop-blur-[40px] backdrop-saturate-[1.8]",
        className,
      )}
    >
      <div className="flex items-end justify-between">
        <span className="flex flex-col">
          <span className="text-[44px] leading-none font-extrabold tracking-[-0.03em] tabular-nums">
            {formatShortTime(now, timeFormat)}
          </span>
          <span className="mt-1.5 text-[15px] font-semibold text-fg-2">
            {now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}
          </span>
        </span>
        <span className="text-[13px] font-bold text-fg-2">{timeZone.replace(/_/g, " ")}</span>
      </div>

      {problem ? (
        <>
          <div className="flex items-center gap-3.5 rounded-[22px] bg-surface p-4 shadow-[var(--shadow-hairline)]">
            <svg viewBox="0 0 48 48" className="size-14 shrink-0 text-fg-3" aria-hidden="true">
              <path d="M14 38h22a8 8 0 0 0 1-15.9A11 11 0 0 0 14.4 26 6 6 0 0 0 14 38z" fill="none" stroke="currentColor" strokeWidth="2.4" strokeDasharray="4 3" />
              <path d="M10 10l28 28" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
            </svg>
            <span className="flex flex-col gap-0.5">
              <span className="text-base font-extrabold">{problem === "failed" ? "Weather unavailable" : "No weather yet"}</span>
              <span className="text-[13px] leading-snug font-semibold text-fg-2">
                {problem === "failed"
                  ? "This browser couldn’t reach the weather service. Check its internet connection, or pick another place."
                  : "This browser didn’t share where it is. Set one place for the whole server and every browser shows its weather."}
              </span>
            </span>
          </div>
          {onSetLocation ? (
            <button type="button" onClick={onSetLocation} className="-mt-1 h-[38px] self-start rounded-full bg-accent-fill px-4 text-sm font-extrabold text-white">
              Set a location
            </button>
          ) : null}
        </>
      ) : (
        <div className="flex flex-col gap-3.5 rounded-[22px] bg-surface p-4 shadow-[var(--shadow-hairline)]">
          <div className="flex items-center gap-3.5">
            <WeatherGlyph code={weather?.current.weatherCode ?? null} className="size-11 text-warn" />
            <span className="flex flex-1 flex-col">
              <span className="text-[40px] leading-none font-extrabold tracking-[-0.03em]">
                {degrees(weather?.current.temperatureC)}
              </span>
              <span className="text-sm font-bold text-fg-2">
                {weather
                  ? `${weather.current.condition} · feels like ${degrees(weather.current.feelsLikeC)}`
                  : "Weather needs your location"}
              </span>
            </span>
            <span className="flex flex-col items-end gap-0.5 text-[13px] font-bold text-fg-2">
              <span>High {degrees(weather?.dailyForecast[0]?.tempMaxC)}</span>
              <span>Low {degrees(weather?.dailyForecast[0]?.tempMinC)}</span>
              {typeof weather?.current.windSpeedKph === "number" ? (
                <span>Wind {Math.round(weather.current.windSpeedKph)} km/h</span>
              ) : null}
            </span>
          </div>
          {forecast.length > 0 ? (
            <div className="flex justify-between border-t border-line pt-3">
              {forecast.map((day) => (
                <span key={day.date} className="flex flex-col items-center gap-1.5 text-xs font-bold">
                  <span className="text-fg-2">
                    {new Date(`${day.date}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" })}
                  </span>
                  <WeatherGlyph code={day.weatherCode} className="size-5 text-fg-2" />
                  <span className="text-sm font-extrabold">{degrees(day.tempMaxC)}</span>
                </span>
              ))}
            </div>
          ) : null}
        </div>
      )}

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-base font-extrabold">
            {month.toLocaleDateString(undefined, { month: "long", year: month.getFullYear() === now.getFullYear() ? undefined : "numeric" })}
          </span>
          <span className="flex gap-1.5">
            <button
              type="button"
              aria-label="Previous month"
              className="flex size-8 items-center justify-center rounded-full bg-window-control hover:bg-pressed"
              onClick={() => setMonth((m) => new Date(m.getFullYear(), m.getMonth() - 1, 1))}
            >
              <ChevronLeftIcon className="size-4" />
            </button>
            <button
              type="button"
              aria-label="Next month"
              className="flex size-8 items-center justify-center rounded-full bg-window-control hover:bg-pressed"
              onClick={() => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + 1, 1))}
            >
              <ChevronRight className="size-4" />
            </button>
          </span>
        </div>
        <div className="grid grid-cols-7 gap-x-1 gap-y-0.5">
          {WEEKDAYS.map((day) => (
            <span key={day} className="text-center text-xs font-extrabold text-fg-2">
              {day}
            </span>
          ))}
          {cells.map((date, index) =>
            date ? (
              <span
                key={date.toISOString()}
                aria-current={date.toDateString() === today ? "date" : undefined}
                className={cn(
                  "flex h-[38px] items-center justify-center rounded-full text-sm tabular-nums",
                  date.toDateString() === today
                    ? "bg-accent-fill font-extrabold text-white"
                    : "font-semibold",
                )}
              >
                {date.getDate()}
              </span>
            ) : (
              <span key={`pad-${index}`} />
            ),
          )}
        </div>
      </div>
    </section>
  );
}
