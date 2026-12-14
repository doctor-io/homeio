"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { TELEMETRY_STATS_PAGE_URL } from "@/lib/shared/contracts/telemetry";
import { formatLogLine, LogsViewer, useLogs } from "@/modules/settings/components/sections/logs-viewer";
import { Card, CardGrid, LogBlock, Row, RowButton, RowSwitch, Tile, Tiles } from "@/modules/settings/components/settings-parts";
import { useTelemetrySettings } from "@/modules/settings/hooks/useTelemetrySettings";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExportDialog, ImportDialog } from "@/modules/settings/components/sections/export-dialog";
import { apiJson } from "@/modules/settings/components/sections/settings-api";
import { LocalHttpsDialog } from "@/modules/settings/components/sections/network-dialogs";
import { TerminalAccountDialog } from "@/modules/settings/components/sections/terminal-account-dialog";
import type { TerminalAccountState } from "@/lib/shared/contracts/terminal";
import { useNetworkOverview } from "@/modules/system/hooks/useNetworkOverview";
import type { DomainsState } from "@/lib/shared/contracts/network";

type SshAccess = { available: boolean; reason: string | null; tailnetOnly: boolean };
const SSH_KEY = ["system", "ssh"] as const;
const TERMINAL_KEY = ["settings", "terminal"] as const;

const RECENT_LINES = 6;

export function AdvancedSection({ onOpenTerminal }: { onOpenTerminal?: () => void }) {
  const [logsOpen, setLogsOpen] = useState(false);
  const [dialog, setDialog] = useState<"export" | "import" | "https" | "terminal" | null>(null);
  const domains = useQuery({ queryKey: ["network", "domains"], queryFn: () => apiJson<DomainsState>("/api/v1/network/domains") });
  const local = domains.data?.domains.find((entry) => entry.target === "lan");
  const network = useNetworkOverview(dialog === "https");
  const lanIp = (network.data?.interfaces.find((iface) => iface.isDefault) ?? network.data?.interfaces.find((iface) => iface.up && iface.ip4))?.ip4?.split("/")[0] ?? null;
  const queryClient = useQueryClient();
  const ssh = useQuery({ queryKey: SSH_KEY, queryFn: () => apiJson<SshAccess>("/api/v1/system/ssh") });
  const setSsh = useMutation({
    mutationFn: (tailnetOnly: boolean) => apiJson<SshAccess>("/api/v1/system/ssh", { method: "PUT", body: { tailnetOnly } }),
    onSuccess: (data) => queryClient.setQueryData(SSH_KEY, data),
  });
  const terminal = useQuery({ queryKey: TERMINAL_KEY, queryFn: () => apiJson<TerminalAccountState>("/api/v1/settings/terminal") });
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
            <Tile icon="folder-data" title="Export settings" sub="One file, to keep or move" onClick={() => setDialog("export")} />
            <Tile icon="backup-code" title="Import settings" sub="From a .homeio file" onClick={() => setDialog("import")} />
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
                "Turned off in this server’s settings file"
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
          <Row
            icon="tailscale"
            label="SSH on the tailnet only"
            hint={setSsh.error ? (setSsh.error as Error).message : ssh.data?.available === false ? ssh.data.reason : "Refuses SSH from anywhere but your Tailscale devices"}
          >
            <RowSwitch
              label="SSH on the tailnet only"
              checked={ssh.data?.tailnetOnly ?? false}
              disabled={!ssh.data?.available || setSsh.isPending}
              onChange={(on) => setSsh.mutate(on)}
            />
          </Row>
          <Row
            icon="secret-key"
            label="HTTPS on this network"
            hint={local ? (local.status === "ok" ? `https://${local.domain}` : local.status === "working" ? `${local.step}…` : (local.error ?? "Failed")) : "A name on your domain with a real certificate, at home only"}
          >
            <RowButton onClick={() => setDialog("https")}>{local ? "Manage" : "Set up"}</RowButton>
          </Row>
          <Row
            icon="terminal-tool"
            label="Terminal account"
            hint={
              !terminal.data
                ? "The account the Terminal signs in as"
                : !terminal.data.available
                  ? (terminal.data.reason ?? "Not available here")
                  : terminal.data.accounts.find((entry) => entry.name === terminal.data.account)?.root
                    ? `Signs in as ${terminal.data.account}, with full control of the server`
                    : `Signs in as ${terminal.data.account}, who uses sudo for root`
            }
          >
            <RowButton disabled={!terminal.data?.available} onClick={() => setDialog("terminal")}>
              Change
            </RowButton>
          </Row>
        </Card>
      </CardGrid>
      {dialog === "export" ? <ExportDialog onOpenChange={(open) => !open && setDialog(null)} /> : null}
      {dialog === "import" ? <ImportDialog onOpenChange={(open) => !open && setDialog(null)} /> : null}
      {dialog === "terminal" && terminal.data ? (
        <TerminalAccountDialog
          state={terminal.data}
          onOpenChange={(open) => !open && setDialog(null)}
          onSaved={(next) => queryClient.setQueryData(TERMINAL_KEY, next)}
        />
      ) : null}
      {dialog === "https" ? <LocalHttpsDialog address={lanIp} onOpenChange={(open) => !open && setDialog(null)} /> : null}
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
