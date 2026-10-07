"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { TELEMETRY_STATS_PAGE_URL } from "@/lib/shared/contracts/telemetry";
import { formatLogLine, LogsViewer, useLogs } from "@/modules/settings/components/sections/logs-viewer";
import { Card, CardGrid, LogBlock, Row, RowSwitch, Tile, Tiles } from "@/modules/settings/components/settings-parts";
import { useTelemetrySettings } from "@/modules/settings/hooks/useTelemetrySettings";
import { useState } from "react";

const RECENT_LINES = 6;

export function AdvancedSection({ onOpenTerminal }: { onOpenTerminal?: () => void }) {
  const [logsOpen, setLogsOpen] = useState(false);
  const recent = useLogs("homeio", false);
  const telemetry = useTelemetrySettings();
  const statsOn = telemetry.settings?.enabled ?? false;
  const lines = (recent.data?.entries ?? []).slice(-RECENT_LINES).map((entry) => formatLogLine(entry, "homeio"));

  return (
    <>
      <CardGrid>
        <Card title="Tools" wide>
          <Tiles>
            <Tile icon="logs" title="Logs" sub="Homeio, system and Docker" onClick={() => setLogsOpen(true)} />
            <Tile icon="terminal-tool" title="Terminal" sub="A shell on the server" disabled={!onOpenTerminal} onClick={onOpenTerminal} />
          </Tiles>
        </Card>
        <Card title="Recent log" wide>
          <LogBlock>
            {recent.isLoading ? "Reading the log…" : lines.length ? lines.join("\n") : (recent.data?.error ?? "Nothing in the log yet.")}
          </LogBlock>
        </Card>
        <Card title="Privacy and access" wide>
          <Row
            icon="secret-key"
            label="Send anonymous usage stats"
            hint={
              telemetry.settings?.disabledByEnv ? (
                "Turned off by HOMEIO_TELEMETRY=false on this server"
              ) : (
                <>
                  A random ID, the version, the system and whether it runs in Docker, twice a day.{" "}
                  <a href={TELEMETRY_STATS_PAGE_URL} target="_blank" rel="noreferrer" className="font-bold text-link hover:underline">
                    See the totals
                  </a>
                </>
              )
            }
          >
            <RowSwitch
              label="Send anonymous usage stats"
              checked={statsOn}
              disabled={telemetry.isLoading || telemetry.isSaving || telemetry.settings?.disabledByEnv}
              onChange={(on) => telemetry.setEnabled(on)}
            />
          </Row>
        </Card>
      </CardGrid>
      <Dialog open={logsOpen} onOpenChange={setLogsOpen}>
        <DialogContent className="sm:max-w-[860px]">
          <DialogHeader className="pr-10">
            <DialogTitle>Logs</DialogTitle>
            <DialogDescription>What Homeio, the system and Docker wrote lately. It refreshes by itself.</DialogDescription>
          </DialogHeader>
          {logsOpen ? <LogsViewer /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
