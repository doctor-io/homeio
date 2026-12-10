"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { ChevronLeft, ChevronRight } from "@/components/icons/platform-icons";
import type { StoreAppSummary } from "@/lib/shared/contracts/apps";
import { cn } from "@/lib/utils";
import { StoreLogo } from "@/modules/apps/components/store/store-app-card";
import { categoryIcon } from "@/modules/apps/components/store/store-model";
import { useRef, useState } from "react";

// The refreshed Discover from the "App Store · Discover, refreshed" boards:
// category chips, a carousel of large banners, tall "popular" cards, a list
// panel and a themed collection. Built to make an app look worth installing.

/** The title row of a store page other than Discover. */
export function StorePageHeader({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex shrink-0 flex-wrap items-end gap-3">
      <div className="flex min-w-[min(100%,240px)] flex-1 flex-col gap-0.5">
        {subtitle ? <span className="truncate text-[13px] font-bold text-fg-2">{subtitle}</span> : null}
        <h1 className="truncate text-[32px] leading-tight font-extrabold tracking-[-0.02em]">{title}</h1>
      </div>
      {children}
    </div>
  );
}

export type StoreChip = { id: string; name: string };

/** "All apps" then every category, one row that scrolls sideways. */
export function CategoryChips({
  categories,
  active,
  onPick,
}: {
  categories: StoreChip[];
  active: string | null;
  onPick: (name: string | null) => void;
}) {
  const chip = (key: string, label: string, icon: React.ReactNode, on: boolean, onClick: () => void) => (
    <button
      key={key}
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "flex h-[42px] shrink-0 items-center gap-2 rounded-full border py-0 pr-4 pl-[7px] text-sm font-bold shadow-[var(--shadow-hairline)] transition-colors",
        on ? "border-accent-fill/40 bg-accent-soft text-accent-ink" : "border-transparent bg-surface text-fg hover:bg-surface-2",
      )}
    >
      {icon}
      {label}
    </button>
  );
  return (
    <div role="group" aria-label="Categories" className="-mx-1 flex shrink-0 gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none]">
      {chip("all", "All apps", <HomeioIcon name="app-store" size={28} lift />, active === null, () => onPick(null))}
      {categories.map((category) =>
        chip(
          category.id,
          category.name,
          <HomeioIcon name={categoryIcon(category.name)} size={28} lift />,
          active === category.name,
          () => onPick(category.name),
        ),
      )}
    </div>
  );
}

// A line written for the banner when the app is one we know; the catalogue's
// tagline otherwise. Keys are app ids squashed to letters and digits.
const HEADLINES: Record<string, string> = {
  immich: "Your photos, off the cloud and on your shelf.",
  paperlessngx: "Every paper you own, one search away.",
  jellyfin: "Your films and series, on every screen at home.",
  nextcloud: "Your files, calendar and contacts, on your own server.",
  homeassistant: "Run the house without anyone else’s cloud.",
  vaultwarden: "Every password you have, kept at home.",
  adguardhome: "No more ads, on every device in the house.",
  navidrome: "Your music collection, streamed anywhere.",
  audiobookshelf: "Every audiobook and podcast, where you left off.",
};

const squash = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

export function bannerHeadline(app: Pick<StoreAppSummary, "id" | "name" | "tagline" | "description">) {
  return HEADLINES[squash(app.id)] ?? HEADLINES[squash(app.name)] ?? app.tagline ?? app.description;
}

// Our own photographs behind the banners, one per slot so neighbours differ.
const BACKDROPS = [4, 12, 7, 15, 9, 18, 2];

/**
 * The large banners: a photo, the app's logo and a line that sells it, its
 * screenshot on the right when the catalogue has one. The next one peeks in.
 */
export function FeaturedCarousel({
  apps,
  renderAction,
  onShow,
}: {
  apps: StoreAppSummary[];
  renderAction: (app: StoreAppSummary) => React.ReactNode;
  onShow: (app: StoreAppSummary) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  if (apps.length === 0) return null;

  const go = (next: number) => {
    const target = Math.max(0, Math.min(apps.length - 1, next));
    const slide = track.current?.children[target] as HTMLElement | undefined;
    if (track.current && slide) track.current.scrollTo({ left: slide.offsetLeft - track.current.offsetLeft, behavior: "smooth" });
    setIndex(target);
  };

  return (
    <section aria-label="Featured" aria-roledescription="carousel" className="flex shrink-0 flex-col gap-3.5">
      <div
        ref={track}
        onScroll={(event) => {
          const box = event.currentTarget;
          const slide = box.children[0] as HTMLElement | undefined;
          if (slide) setIndex(Math.round(box.scrollLeft / (slide.offsetWidth + 16)));
        }}
        className="-mx-[22px] flex snap-x snap-mandatory gap-4 overflow-x-auto scroll-px-[22px] px-[22px] [scrollbar-width:none]"
      >
        {apps.map((app, at) => (
          <article
            key={app.id}
            aria-label={app.name}
            className="relative flex min-h-[318px] w-[min(900px,88%)] shrink-0 snap-start items-center gap-9 overflow-hidden rounded-[30px] bg-[#172447] py-8 pl-11 text-white"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- our own photo, a backdrop */}
            <img src={`/images/${BACKDROPS[at % BACKDROPS.length]}.jpg`} alt="" className="absolute inset-0 size-full object-cover" />
            <span aria-hidden className="absolute inset-0 bg-[linear-gradient(90deg,rgba(10,16,34,0.88)_0%,rgba(10,16,34,0.6)_45%,rgba(10,16,34,0.2)_100%)]" />
            <div className="relative flex w-[330px] max-w-full shrink-0 flex-col gap-3 pr-6">
              <span className="w-fit rounded-[26px] shadow-[0_14px_32px_rgba(0,0,0,0.35)]">
                <StoreLogo app={app} size={84} />
              </span>
              <span className="mt-1 text-[15px] font-bold text-white/80">
                {[app.name, app.categories[0]].filter(Boolean).join(" · ")}
              </span>
              <h2 className="line-clamp-3 text-[31px] leading-[1.12] font-extrabold tracking-[-0.02em] text-balance">{bannerHeadline(app)}</h2>
              <div className="mt-1.5 flex flex-wrap gap-2.5">
                {renderAction(app)}
                <button
                  type="button"
                  onClick={() => onShow(app)}
                  className="h-11 rounded-full bg-white/15 px-5 text-[15px] font-bold text-white transition-colors hover:bg-white/25"
                >
                  See the app
                </button>
              </div>
            </div>
            {app.heroImageUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- the catalogue's screenshot
              <img
                src={app.heroImageUrl}
                alt={`${app.name} screenshot`}
                className="relative -mb-8 hidden h-[270px] min-w-0 flex-1 self-end rounded-tl-[18px] bg-white object-cover object-left-top shadow-[0_20px_50px_rgba(0,0,0,0.4)] @3xl/store:block"
              />
            ) : null}
          </article>
        ))}
      </div>
      {apps.length > 1 ? (
        <div className="flex items-center justify-between">
          <div className="flex h-[34px] items-center gap-1.5 rounded-full bg-window-control px-3">
            {apps.map((app, at) => (
              <button
                key={app.id}
                type="button"
                aria-label={`Show ${app.name}`}
                aria-current={at === index ? "true" : undefined}
                onClick={() => go(at)}
                className={cn("h-1.5 rounded-full transition-[width,background-color]", at === index ? "w-[22px] bg-fg" : "w-1.5 bg-fg-3")}
              />
            ))}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              aria-label="Previous"
              disabled={index === 0}
              onClick={() => go(index - 1)}
              className="flex size-[38px] items-center justify-center rounded-full bg-window-control text-fg transition-colors hover:bg-pressed disabled:opacity-40"
            >
              <ChevronLeft className="size-4" strokeWidth={2.6} />
            </button>
            <button
              type="button"
              aria-label="Next"
              disabled={index >= apps.length - 1}
              onClick={() => go(index + 1)}
              className="flex size-[38px] items-center justify-center rounded-full bg-window-control text-fg transition-colors hover:bg-pressed disabled:opacity-40"
            >
              <ChevronRight className="size-4" strokeWidth={2.6} />
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** A section title with "See all". */
export function SectionTitle({ title, onSeeAll }: { title: string; onSeeAll?: () => void }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h2 className="text-[22px] font-extrabold tracking-[-0.01em]">{title}</h2>
      {onSeeAll ? (
        <button type="button" onClick={onSeeAll} className="text-sm font-bold text-link hover:underline">
          See all
        </button>
      ) : null}
    </div>
  );
}

/** "Popular on Homeio servers": tall cards, a big logo, the name and its category. */
export function TallCards({ apps, onShow }: { apps: StoreAppSummary[]; onShow: (app: StoreAppSummary) => void }) {
  return (
    <div role="group" aria-label="Popular apps" className="grid grid-cols-2 gap-3 @2xl/store:grid-cols-4 @5xl/store:grid-cols-7">
      {apps.map((app) => (
        <button
          key={app.id}
          type="button"
          onClick={() => onShow(app)}
          className="flex h-44 min-w-0 flex-col items-center justify-center gap-1.5 rounded-[24px] bg-surface px-3 text-center shadow-[var(--shadow-hairline)] transition-shadow hover:shadow-[var(--shadow-float)]"
        >
          <span className="mb-1.5 rounded-[21px] shadow-[0_2px_8px_rgba(0,0,0,0.14)]">
            <StoreLogo app={app} size={68} lift />
          </span>
          <span className="w-full truncate text-[15px] font-extrabold">{app.name}</span>
          <span className="w-full truncate text-[13px] font-semibold text-fg-2">{app.categories[0] ?? app.sourceName}</span>
        </button>
      ))}
    </div>
  );
}

/** A panel of apps in three columns: logo, name, one line, and its action. */
export function ListPanel({
  title,
  apps,
  renderAction,
  onShow,
  onSeeAll,
}: {
  title: string;
  apps: StoreAppSummary[];
  renderAction: (app: StoreAppSummary) => React.ReactNode;
  onShow: (app: StoreAppSummary) => void;
  onSeeAll?: () => void;
}) {
  return (
    <section aria-label={title} className="shrink-0 rounded-[28px] bg-surface px-[26px] pt-[22px] pb-3 shadow-[var(--shadow-hairline)]">
      <div className="mb-2">
        <SectionTitle title={title} onSeeAll={onSeeAll} />
      </div>
      <div className="grid grid-cols-1 gap-x-7 @3xl/store:grid-cols-2 @5xl/store:grid-cols-3">
        {apps.map((app) => (
          <div key={app.id} className="flex min-h-[76px] items-center gap-3.5 border-b border-line last:border-transparent">
            <button type="button" onClick={() => onShow(app)} className="flex min-w-0 flex-1 items-center gap-3.5 text-left">
              <StoreLogo app={app} size={52} lift />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-base font-extrabold">{app.name}</span>
                <span className="truncate text-[13px] font-medium text-fg-2">{app.tagline ?? app.description}</span>
              </span>
            </button>
            {renderAction(app)}
          </div>
        ))}
      </div>
    </section>
  );
}

/** A theme across a category: three logos fanned out, a line, and a shelf of its apps. */
export function CollectionBanner({
  label,
  title,
  text,
  apps,
  total,
  onBrowse,
  onShow,
}: {
  label: string;
  title: string;
  text: string;
  apps: StoreAppSummary[];
  total: number;
  onBrowse: () => void;
  onShow: (app: StoreAppSummary) => void;
}) {
  const [left, middle, right] = apps;
  return (
    <section aria-label={`${label}: ${title}`} className="flex shrink-0 flex-col overflow-hidden rounded-[28px] bg-surface shadow-[var(--shadow-hairline)]">
      <div className="flex flex-col items-start gap-6 p-6 @4xl/store:h-[248px] @4xl/store:flex-row @4xl/store:items-center @4xl/store:p-0">
        <div aria-hidden className="relative hidden h-[248px] w-[min(640px,50%)] shrink-0 @4xl/store:block">
          {left ? (
            <span className="absolute top-[46px] left-[70px] -rotate-12 rounded-[40px] shadow-[0_22px_40px_rgba(0,0,0,0.22)]">
              <StoreLogo app={left} size={132} />
            </span>
          ) : null}
          {middle ? (
            <span className="animate-homeio-float absolute top-5 left-[230px] z-[1] rotate-4 rounded-[50px] shadow-[0_26px_48px_rgba(0,0,0,0.26)]">
              <StoreLogo app={middle} size={168} />
            </span>
          ) : null}
          {right ? (
            <span className="absolute top-16 left-[420px] rotate-[14deg] rounded-[38px] shadow-[0_22px_40px_rgba(0,0,0,0.22)]">
              <StoreLogo app={right} size={124} />
            </span>
          ) : null}
        </div>
        <div className="flex flex-col gap-2.5 @4xl/store:pr-11">
          <span className="text-sm font-extrabold text-accent-ink">{label}</span>
          <h2 className="text-[30px] leading-[1.12] font-extrabold tracking-[-0.02em] text-balance">{title}</h2>
          <p className="max-w-[440px] text-[15px] font-medium text-fg-2">{text}</p>
          <button
            type="button"
            onClick={onBrowse}
            className="mt-1 flex h-10 w-fit items-center gap-1.5 rounded-full bg-window-control px-[18px] text-sm font-bold transition-colors hover:bg-pressed"
          >
            Browse {total} apps
            <ChevronRight className="size-3.5" strokeWidth={2.8} />
          </button>
        </div>
      </div>
      <div className="flex gap-2 overflow-x-auto px-[22px] pb-[18px] [scrollbar-width:none]">
        {apps.map((app) => (
          <button
            key={app.id}
            type="button"
            onClick={() => onShow(app)}
            className="flex h-12 shrink-0 items-center gap-2.5 rounded-2xl bg-bg py-0 pr-4 pl-2 text-sm font-extrabold transition-colors hover:bg-surface-2"
          >
            <StoreLogo app={app} size={34} />
            {app.name}
          </button>
        ))}
      </div>
    </section>
  );
}
