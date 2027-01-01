"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import { Search, X } from "@/components/icons/platform-icons";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useDesktopPreferences } from "@/hooks/useDesktopPreferences";
import type { AccentColorOption, AppearanceSettings, WallpaperOption } from "@/lib/desktop/appearance";
import { cn } from "@/lib/utils";
import { AboutSection } from "@/modules/settings/components/sections/about-section";
import { AdvancedSection } from "@/modules/settings/components/sections/advanced-section";
import { AppearanceSection } from "@/modules/settings/components/sections/appearance-section";
import { BackupAction, BackupSection } from "@/modules/settings/components/sections/backup-section";
import { DockerSection } from "@/modules/settings/components/sections/docker-section";
import { GeneralSection } from "@/modules/settings/components/sections/general-section";
import { HaSection } from "@/modules/settings/components/sections/ha-section";
import { IntegrationsSection } from "@/modules/settings/components/sections/integrations-section";
import { NetworkSection } from "@/modules/settings/components/sections/network-section";
import { NotificationsSection } from "@/modules/settings/components/sections/notifications-section";
import { PowerSection } from "@/modules/settings/components/sections/power-section";
import { SecuritySection } from "@/modules/settings/components/sections/security-section";
import { StorageAction, StorageSection } from "@/modules/settings/components/sections/storage-section";
import { TasksSection } from "@/modules/settings/components/sections/tasks-section";
import { UpdatesSection } from "@/modules/settings/components/sections/updates-section";
import { UsersSection } from "@/modules/settings/components/sections/users-section";
import {
  isSettingsSectionId,
  matchesSettingsSearch,
  SETTINGS_SECTIONS,
  type SettingsSectionId,
} from "@/modules/settings/components/settings-model";
import { PRIMARY_BUTTON, SectionHeader } from "@/modules/settings/components/settings-parts";
import { useSettingsBackend } from "@/modules/settings/hooks/useSettingsBackend";
import { useState, type ReactNode } from "react";

export type SettingsPanelProps = {
  appearance: AppearanceSettings;
  wallpaperOptions: WallpaperOption[];
  accentOptions: AccentColorOption[];
  onAppearanceChange: (patch: Partial<AppearanceSettings>) => void;
  /** A section to show, from the launcher, a notification or another window. */
  selectedSection?: string | null;
  onOpenDiskManager?: () => void;
  onOpenTerminal?: () => void;
  onOpenFiles?: () => void;
};

function SettingsSidebar({
  active,
  search,
  onSearch,
  onSelect,
  className,
}: {
  active: SettingsSectionId;
  search: string;
  onSearch: (value: string) => void;
  onSelect: (id: SettingsSectionId) => void;
  className?: string;
}) {
  const shown = SETTINGS_SECTIONS.filter((section) => matchesSettingsSearch(section, search));
  const searching = search.trim().length > 0;

  return (
    <nav aria-label="Settings" className={cn("flex min-h-0 w-[240px] shrink-0 flex-col gap-0.5 pt-0.5", className)}>
      <label className="mb-2 flex h-[42px] shrink-0 items-center gap-2 rounded-full bg-surface-2 px-3.5 text-fg-2 focus-within:ring-[3px] focus-within:ring-ring/40">
        <Search className="size-[15px] shrink-0" strokeWidth={2.4} />
        <input
          type="search"
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && shown[0]) onSelect(shown[0].id);
            if (event.key === "Escape" && search) {
              event.stopPropagation();
              onSearch("");
            }
          }}
          placeholder="Search settings"
          aria-label="Search settings"
          className="min-w-0 flex-1 bg-transparent text-sm font-medium text-fg outline-none placeholder:text-fg-3 [&::-webkit-search-cancel-button]:hidden"
        />
        {search ? (
          <button type="button" aria-label="Clear the search" onClick={() => onSearch("")} className="text-fg-3 hover:text-fg">
            <X className="size-4" />
          </button>
        ) : null}
      </label>
      <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1 pb-1">
        {shown.map((section, index) => {
          const current = section.id === active;
          const newGroup = !searching && index > 0 && shown[index - 1].group !== section.group;
          return (
            <button
              key={section.id}
              type="button"
              aria-current={current ? "page" : undefined}
              onClick={() => onSelect(section.id)}
              className={cn(
                "flex h-10 shrink-0 items-center gap-3 rounded-full px-2.5 text-left text-[14.5px] transition-colors",
                newGroup && "mt-2.5",
                current ? "bg-info-soft font-extrabold text-info-ink" : "font-semibold text-fg hover:bg-hover",
              )}
            >
              <HomeioIcon name={section.icon} size={30} lift />
              {section.label}
            </button>
          );
        })}
        {shown.length === 0 ? <p className="px-3 py-2 text-sm font-semibold text-fg-2">Nothing matches.</p> : null}
      </div>
    </nav>
  );
}

/** The Settings window from the canvas: the sections on the glass, one section beside them. */
export function SettingsPanel({
  appearance,
  wallpaperOptions,
  accentOptions,
  onAppearanceChange,
  selectedSection,
  onOpenDiskManager,
  onOpenTerminal,
  onOpenFiles,
}: SettingsPanelProps) {
  const backend = useSettingsBackend();
  const preferences = useDesktopPreferences();
  const { data: user } = useCurrentUser();
  const isDemoMode = backend.general.isDemoMode;
  const twoFactorOn = (user?.twoFactor ?? backend.general.twoFactor).enabled;

  const [active, setActive] = useState<SettingsSectionId>(isSettingsSectionId(selectedSection) ? selectedSection : "general");
  const [search, setSearch] = useState("");
  // Narrow windows show the list or a section, not both.
  const [showNav, setShowNav] = useState(false);
  const [creatingTask, setCreatingTask] = useState(false);

  // A request from elsewhere (launcher, notification) moves to that section.
  const [handledRequest, setHandledRequest] = useState(selectedSection ?? null);
  if ((selectedSection ?? null) !== handledRequest) {
    setHandledRequest(selectedSection ?? null);
    if (isSettingsSectionId(selectedSection)) {
      setActive(selectedSection);
      setShowNav(false);
    }
  }

  const section = SETTINGS_SECTIONS.find((entry) => entry.id === active) ?? SETTINGS_SECTIONS[0];

  function select(id: SettingsSectionId) {
    setActive(id);
    setShowNav(false);
  }

  let action: ReactNode = null;
  if (active === "storage") action = <StorageAction onOpenDiskManager={onOpenDiskManager} />;
  if (active === "backup") action = <BackupAction backend={backend} />;
  if (active === "scheduled-tasks") {
    action = (
      <button type="button" className={PRIMARY_BUTTON} disabled={isDemoMode} onClick={() => setCreatingTask(true)}>
        New task
      </button>
    );
  }

  const bodies: Record<SettingsSectionId, () => ReactNode> = {
    general: () => (
      <GeneralSection
        backend={backend}
        preferences={preferences}
        weatherLocation={appearance.weatherLocation}
        onWeatherLocationChange={(weatherLocation) => onAppearanceChange({ weatherLocation })}
        twoFactorOn={twoFactorOn}
        onOpenUsers={() => select("users")}
        onOpenNetwork={() => select("network")}
      />
    ),
    appearance: () => (
      <AppearanceSection
        appearance={appearance}
        wallpaperOptions={wallpaperOptions}
        accentOptions={accentOptions}
        onAppearanceChange={onAppearanceChange}
      />
    ),
    updates: () => <UpdatesSection backend={backend} preferences={preferences} />,
    network: () => (
      <NetworkSection
        backend={backend}
        twoFactorOn={twoFactorOn}
        onOpenUsers={() => select("users")}
      />
    ),
    storage: () => <StorageSection backend={backend} onOpenFiles={onOpenFiles} />,
    docker: () => <DockerSection backend={backend} />,
    integrations: () => <IntegrationsSection />,
    "scheduled-tasks": () => <TasksSection creating={creatingTask} onCreatingChange={setCreatingTask} />,
    backup: () => <BackupSection backend={backend} />,
    ha: () => <HaSection />,
    users: () => (
      <UsersSection
        username={user?.username ?? backend.general.username}
        twoFactor={user?.twoFactor ?? backend.general.twoFactor}
        isDemoMode={isDemoMode}
      />
    ),
    security: () => <SecuritySection backend={backend} isDemoMode={isDemoMode} />,
    notifications: () => <NotificationsSection preferences={preferences} isDemoMode={isDemoMode} />,
    power: () => <PowerSection backend={backend} isDemoMode={isDemoMode} />,
    advanced: () => <AdvancedSection onOpenTerminal={onOpenTerminal} />,
    about: () => <AboutSection backend={backend} />,
  };

  return (
    <div className="@container/settings flex h-full gap-3.5 px-3.5 pb-3.5 font-sans text-fg">
      <SettingsSidebar
        active={active}
        search={search}
        onSearch={setSearch}
        onSelect={select}
        className={showNav ? "flex w-full @3xl/settings:w-[240px]" : "hidden @3xl/settings:flex"}
      />
      <main
        aria-label={section.label}
        className={cn(
          "min-h-0 min-w-0 flex-1 flex-col gap-3.5 overflow-y-auto rounded-3xl bg-bg px-6 py-[22px]",
          showNav ? "hidden @3xl/settings:flex" : "flex",
        )}
      >
        <SectionHeader group={SETTINGS_SECTIONS.filter((s) => s.group === section.group).length > 1 ? section.group : ""} title={section.label} onOpenNav={() => setShowNav(true)}>
          {action}
        </SectionHeader>
        {/* Keyed, so a section's dialogs and drafts start fresh each visit. */}
        <div key={active} className="contents">
          {bodies[active]()}
        </div>
      </main>
    </div>
  );
}
