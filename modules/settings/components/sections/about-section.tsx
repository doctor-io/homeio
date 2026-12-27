"use client";

import { TELEMETRY_STATS_PAGE_URL } from "@/lib/shared/contracts/telemetry";
import { queryKeys } from "@/lib/shared/query-keys";
import { Card, CardGrid, Hero, Row, RowButton } from "@/modules/settings/components/settings-parts";
import type { SettingsBackend } from "@/modules/settings/components/settings-model";
import { useQuery } from "@tanstack/react-query";

const REPO_URL = "https://github.com/doctor-io/homeio";
const DISCORD_URL = "https://discord.gg/KFzTbRbex3";
const SPONSOR_URL = "https://github.com/sponsors/doctor-io";
const COFFEE_URL = "https://buymeacoffee.com/doctor.io";
// Fetched by the browser only while this page is open. GitHub allows 60
// unauthenticated calls an hour per IP, so the answer is kept for hours.
const STALE_MS = 6 * 60 * 60 * 1000;

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`Failed to fetch ${url}`);
  return (await res.json()) as T;
}

function formatCount(value: number | undefined) {
  return value === undefined ? "—" : value.toLocaleString();
}

const LINK_BUTTON =
  "inline-flex h-11 items-center rounded-full px-5 text-[15px] font-extrabold";

export function AboutSection({ backend }: { backend: SettingsBackend }) {
  const stars = useQuery({
    queryKey: queryKeys.githubStars,
    queryFn: () => fetchJson<{ stargazers_count: number }>("https://api.github.com/repos/doctor-io/homeio"),
    staleTime: STALE_MS,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const stats = useQuery({
    queryKey: queryKeys.publicStats,
    queryFn: () => fetchJson<{ activeNow?: number; totalReported: number }>("https://homeio.app/api/stats"),
    staleTime: STALE_MS,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const updates = backend.updates;
  const version = updates.currentVersion || backend.general.appVersion;

  return (
    <>
      <Hero
        label="About Homeio"
        icon="homeio-box"
        iconSize={104}
        title={`Homeio ${version}`}
        sub="Free and open source under AGPL-3.0. No paid plans, nothing locked."
        chips={[
          updates.updateAvailable
            ? { text: `${updates.latestVersion} is ready`, tone: "warn" }
            : { text: "Up to date", tone: "ok" },
        ]}
        actions={
          <>
            <a href={`${REPO_URL}/releases/tag/v${version}`} target="_blank" rel="noreferrer" className={`${LINK_BUTTON} bg-accent-fill text-white hover:brightness-110`}>
              Release notes
            </a>
            <a href={REPO_URL} target="_blank" rel="noreferrer" className={`${LINK_BUTTON} bg-surface-2 text-fg hover:bg-surface-3`}>
              Source code
            </a>
          </>
        }
        stats={[
          { label: "Stars on GitHub", value: formatCount(stars.data?.stargazers_count) },
          { label: "Servers running Homeio", value: formatCount(stats.data?.activeNow) },
        ]}
      />
      <CardGrid>
        <Card title="Community">
          <Row icon="category-developer" label="GitHub" hint="Code, issues and discussions">
            <RowButton href={REPO_URL}>Open</RowButton>
          </Row>
          <Row icon="users" label="Discord" hint="Ask questions and share your setup">
            <RowButton href={DISCORD_URL}>Join</RowButton>
          </Row>
          <Row icon="cloud-on-demand" label="Servers running Homeio" hint="Counted from anonymous usage data">
            <RowButton href={TELEMETRY_STATS_PAGE_URL}>See the numbers</RowButton>
          </Row>
        </Card>
        <Card title="Support Homeio">
          <Row icon="heart" label="Sponsor on GitHub" hint="Monthly or one time">
            <RowButton tone="primary" href={SPONSOR_URL}>
              Sponsor
            </RowButton>
          </Row>
          <Row icon="heart" label="Buy me a coffee" hint="A one-off thank you">
            <RowButton href={COFFEE_URL}>Open</RowButton>
          </Row>
          <Row icon="bug" label="Diagnostic report" hint="Download version, platform and tool availability only. Review before sharing.">
            <RowButton href="/api/v1/system/diagnostics">Download</RowButton>
          </Row>
          <Row icon="bug" label="Report a problem" hint="Opens an issue on GitHub">
            <RowButton href={`${REPO_URL}/issues/new`}>Report</RowButton>
          </Row>
        </Card>
      </CardGrid>
    </>
  );
}
