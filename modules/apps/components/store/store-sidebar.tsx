"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Search, X } from "@/components/icons/platform-icons";
import { cn } from "@/lib/utils";
import { categoryIcon, isSameView, type StoreView } from "@/modules/apps/components/store/store-model";

export type StoreCategory = { id: string; name: string; appCount: number };

type NavItem = { view: StoreView; label: string; count?: number; countIsNews?: boolean };

/** The App Store's left column from the canvas: search, the five places, then categories. */
export function StoreSidebar({
  className,
  view,
  search,
  appCount,
  installedCount,
  updateCount,
  sourceCount,
  categories,
  onSearch,
  onNavigate,
}: {
  className?: string;
  view: StoreView | null;
  search: string;
  appCount: number;
  installedCount: number;
  updateCount: number;
  sourceCount: number;
  categories: StoreCategory[];
  onSearch: (value: string) => void;
  onNavigate: (view: StoreView) => void;
}) {
  const nav: NavItem[] = [
    { view: { kind: "discover" }, label: "Discover" },
    { view: { kind: "installed" }, label: "Installed", count: installedCount },
    { view: { kind: "updates" }, label: "Updates", count: updateCount, countIsNews: true },
    { view: { kind: "sources" }, label: "Sources", count: sourceCount },
    { view: { kind: "custom" }, label: "Custom app" },
  ];
  const searching = search.trim().length > 0;

  return (
    <nav aria-label="App Store" className={cn("flex min-h-0 w-[220px] shrink-0 flex-col gap-1 pt-1", className)}>
      <label className="mb-2 flex h-11 shrink-0 items-center gap-2.5 rounded-full bg-surface-2 px-3.5 text-fg-3 focus-within:ring-[3px] focus-within:ring-ring/40">
        <Search className="size-4 shrink-0" strokeWidth={2.4} />
        <input
          type="search"
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && search) {
              event.stopPropagation();
              onSearch("");
            }
          }}
          placeholder={appCount > 0 ? `Search ${appCount} apps` : "Search apps"}
          aria-label="Search apps"
          className="min-w-0 flex-1 bg-transparent text-sm font-medium text-fg outline-none placeholder:text-fg-3 [&::-webkit-search-cancel-button]:hidden"
        />
        {search ? (
          <button type="button" aria-label="Clear the search" onClick={() => onSearch("")} className="text-fg-3 hover:text-fg">
            <X className="size-4" />
          </button>
        ) : null}
      </label>

      <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-1 pb-1">
        {nav.map((item) => {
          const active = !searching && view !== null && isSameView(view, item.view);
          return (
            <button
              key={item.label}
              type="button"
              onClick={() => onNavigate(item.view)}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex h-11 shrink-0 items-center justify-between rounded-full px-4 text-left text-[15px] transition-colors",
                active ? "bg-accent-soft font-extrabold text-accent-ink" : "font-semibold text-fg hover:bg-hover",
              )}
            >
              <span>{item.label}</span>
              {item.count ? (
                <span
                  className={cn(
                    "text-[13px] font-bold tabular-nums",
                    active || item.countIsNews ? "text-accent-ink" : "text-fg-3",
                  )}
                >
                  {item.count}
                </span>
              ) : null}
            </button>
          );
        })}

        {categories.length > 0 ? (
          <>
            <span className="px-4 pt-4 pb-1.5 text-[13px] font-bold text-fg-3">Categories</span>
            {categories.map((category) => {
              const target: StoreView = { kind: "category", name: category.name };
              const active = !searching && view !== null && isSameView(view, target);
              return (
                <button
                  key={category.id}
                  type="button"
                  onClick={() => onNavigate(target)}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex h-10 shrink-0 items-center justify-between rounded-[20px] px-4 text-left text-[15px] font-semibold transition-colors",
                    active ? "bg-accent-soft text-accent-ink" : "text-fg hover:bg-hover",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <HomeioIcon name={categoryIcon(category.name)} size={26} lift />
                    <span className="truncate">{category.name}</span>
                  </span>
                  <span className="text-[13px] font-semibold text-fg-3 tabular-nums">{category.appCount}</span>
                </button>
              );
            })}
          </>
        ) : null}
      </div>
    </nav>
  );
}
