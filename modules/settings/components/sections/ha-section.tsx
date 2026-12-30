"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { HaStatus } from "@/lib/shared/contracts/ha";
import { queryKeys } from "@/lib/shared/query-keys";
import { Chip, Hero, PRIMARY_BUTTON, SECONDARY_BUTTON, type Tone } from "@/modules/settings/components/settings-parts";
import { apiJson } from "@/modules/settings/components/sections/settings-api";

const REASON_TEXT: Record<string, string> = {
  standalone: "Single-node installation. High availability is off.",
  "primary-verified": "This node is the verified active writer.",
  standby: "Standby node. Protected apps and shared jobs stay stopped here.",
  quarantined: "Quarantined after handoff. Reverse replication must complete before this node can serve again.",
  "ownership-required": "Ownership could not be verified against a peer, so shared writers stay blocked. Check the other node is reachable.",
  "operation-in-progress": "A handoff operation is in progress or was interrupted. Shared writers stay blocked until it completes or is recovered.",
  "enrollment-mismatch": "Cluster state and enrollment marker disagree. Shared writers stay blocked; do not delete either record.",
  "missing-or-invalid": "HA state is missing or unreadable. Shared writers stay blocked.",
  "not-configured": "HA is enabled but HOMEIO_HA_STATE_DIR is not set to a private node-local directory.",
};

function roleTone(status: HaStatus): Tone {
  if (!status.enabled) return "off";
  if (status.sharedWrites) return "ok";
  if (status.role === "standby") return "info";
  return "warn";
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2">
      <span className="text-sm font-bold text-fg-2">{label}</span>
      <span className="min-w-0 truncate text-sm font-extrabold">{value}</span>
    </div>
  );
}


function HaOperationButtons(props: {
  status: HaStatus; configured: boolean;
  syncPending: boolean; switchoverPending: boolean;
  onSync: () => void; onSwitchover: (kind: "switchover" | "failback") => void;
}) {
  const disabled = props.status.role !== "primary" || !props.configured;
  const title = props.configured ? undefined : "Save peer/dataset configuration first";
  return (
    <>
      <button type="button" className={SECONDARY_BUTTON} title={title}
        disabled={disabled || props.syncPending} onClick={props.onSync}>
        {props.syncPending ? "Syncing…" : "Sync now"}
      </button>
      <button type="button" className={SECONDARY_BUTTON} title={title}
        disabled={disabled || props.switchoverPending}
        onClick={() => props.onSwitchover("switchover")}>
        {props.switchoverPending ? "Handing over…" : "Fail over…"}
      </button>
      <button type="button" className={SECONDARY_BUTTON} title={title}
        disabled={disabled || props.switchoverPending}
        onClick={() => props.onSwitchover("failback")}>
        Fail back…
      </button>
    </>
  );
}

function HaActions({ status, onRefresh }: { status: HaStatus; onRefresh: () => void }) {
  const queryClient = useQueryClient();
  const [host, setHost] = useState("");
  const [port, setPort] = useState("47821");
  const [joinCode, setJoinCode] = useState("");
  const [issuedCode, setIssuedCode] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.haStatus });
  const run = async (action: () => Promise<unknown>) => {
    setActionError(null);
    try { await action(); await refresh(); }
    catch (error) {
      setActionError(error instanceof Error ? error.message : "That didn't work.");
    }
  };
  const createCluster = useMutation({
    mutationFn: () => apiJson<HaStatus>("/api/v1/settings/ha/cluster", { method: "POST", body: {} }),
  });
  const issueCode = useMutation({
    mutationFn: () => apiJson<{ code: string }>("/api/v1/settings/ha/join-code", {
      method: "POST", body: { host, port: Number(port) },
    }),
  });
  const configQuery = useQuery({
    queryKey: ["settings", "ha", "config"],
    queryFn: () => apiJson<unknown>("/api/v1/settings/ha/config"),
    enabled: status.enabled,
  });
  const configured = Boolean(configQuery.data);
  const syncNow = useMutation({
    mutationFn: () => apiJson("/api/v1/settings/ha/sync", { method: "POST", body: {} }),
  });
  const switchover = useMutation({
    mutationFn: (kind: "switchover" | "failback") =>
      apiJson("/api/v1/settings/ha/switchover", { method: "POST", body: { kind } }),
  });
  const claimCode = useMutation({
    mutationFn: () => apiJson<HaStatus>("/api/v1/settings/ha/join", {
      method: "POST", body: { code: joinCode.trim() },
    }),
  });

  return (
      <section aria-label="HA actions" className="rounded-[26px] bg-surface px-[22px] py-4 shadow-[var(--shadow-hairline)]">
        <p className="text-sm font-bold text-fg-2">
          {status.enabled
            ? "Failover is manual and signed: the active node quiesces, sends a final verified checkpoint, and only then hands over. A missing heartbeat never promotes a standby."
            : "To use HA, set HOMEIO_HA_ENABLED=true and HOMEIO_HA_STATE_DIR to a private node-local directory on each node, then restart Homeio. Creating or joining a cluster appears here once HA is enabled."}
        </p>
        {actionError ? (
          <p role="alert" className="mt-3 text-sm font-bold text-danger-ink">
            {actionError === "This action needs your password again"
              ? "Re-enter your password (lock and unlock, or sign in again), then retry."
              : actionError}
          </p>
        ) : null}
        {status.enabled && status.role === "standalone" ? (
          <div className="mt-3 flex flex-col gap-3">
            <div className="flex flex-wrap gap-2">
              <button type="button" className={PRIMARY_BUTTON} disabled={createCluster.isPending}
                onClick={() => void run(() => createCluster.mutateAsync())}>
                Create cluster on this node
              </button>
            </div>
            <label className="flex flex-col gap-1 text-sm font-bold text-fg-2">
              Or paste a join code from the active node
              <textarea value={joinCode} onChange={(event) => setJoinCode(event.target.value)}
                rows={3} className="rounded-2xl bg-surface-2 px-3 py-2 font-mono text-xs text-fg" />
            </label>
            <div>
              <button type="button" className={SECONDARY_BUTTON}
                disabled={!joinCode.trim() || claimCode.isPending}
                onClick={() => void run(() => claimCode.mutateAsync())}>
                Join cluster
              </button>
            </div>
          </div>
        ) : null}
        {status.enabled && status.role === "primary" ? (
          <div className="mt-3 flex flex-col gap-3">
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1 text-sm font-bold text-fg-2">
                LAN/Tailscale address of this node
                <input value={host} onChange={(event) => setHost(event.target.value)}
                  placeholder="192.168.1.10" className="h-11 rounded-full bg-surface-2 px-4 text-fg" />
              </label>
              <label className="flex flex-col gap-1 text-sm font-bold text-fg-2">
                Port
                <input value={port} onChange={(event) => setPort(event.target.value)}
                  inputMode="numeric" className="h-11 w-28 rounded-full bg-surface-2 px-4 text-fg" />
              </label>
              <button type="button" className={PRIMARY_BUTTON}
                disabled={!host.trim() || issueCode.isPending}
                onClick={() => void run(async () => {
                  const issued = await issueCode.mutateAsync();
                  setIssuedCode(issued.code);
                })}>
                Create join code
              </button>
            </div>
            {issuedCode ? (
              <label className="flex flex-col gap-1 text-sm font-bold text-fg-2">
                Join code (single use, expires in 10 minutes — treat as a secret)
                <textarea readOnly value={issuedCode} rows={3}
                  className="rounded-2xl bg-surface-2 px-3 py-2 font-mono text-xs text-fg" />
              </label>
            ) : null}
          </div>
        ) : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <HaOperationButtons status={status} configured={configured}
            syncPending={syncNow.isPending} switchoverPending={switchover.isPending}
            onSync={() => void run(() => syncNow.mutateAsync())}
            onSwitchover={(kind) => void run(() => switchover.mutateAsync(kind))} />
          <button type="button" className={SECONDARY_BUTTON} onClick={onRefresh}>
            Refresh
          </button>
        </div>
      </section>
  );
}

export function HaSection() {
  const query = useQuery({
    queryKey: queryKeys.haStatus,
    queryFn: () => apiJson<HaStatus>("/api/v1/settings/ha"),
    refetchInterval: 15_000,
  });
  const status = query.data;
  if (query.isPending) {
    return <p className="text-sm font-bold text-fg-2">Loading high availability status…</p>;
  }
  if (query.isError || !status) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm font-bold text-fg-2">Could not read HA status.</p>
        <button type="button" className={SECONDARY_BUTTON} onClick={() => void query.refetch()}>
          Try again
        </button>
      </div>
    );
  }

  const title = !status.enabled
    ? "Single node"
    : status.role === "primary"
      ? "Active node"
      : status.role === "standby"
        ? "Standby node"
        : status.role === "quarantined"
          ? "Quarantined"
          : "HA blocked";

  return (
    <div className="flex min-w-0 flex-col gap-3.5">
      <Hero
        label="High availability"
        icon="auto-heal"
        title={title}
        sub={REASON_TEXT[status.reason] ?? status.reason}
        chips={[
          { text: status.enabled ? "HA enabled" : "HA off", tone: roleTone(status) },
          { text: status.sharedWrites ? "Writer" : "Not writing", tone: status.sharedWrites ? "ok" : "off" },
          { text: "Manual failover", tone: "info" },
        ]}
        stats={[
          { label: "Members", value: String(status.members.length || 1) },
          { label: "Generation", value: status.generation === null ? "—" : String(status.generation) },
        ]}
      />
      <section aria-label="Cluster details" className="rounded-[26px] bg-surface px-[22px] py-3 shadow-[var(--shadow-hairline)]">
        <Row label="Role" value={status.role} />
        <Row label="This node" value={status.nodeId ?? "—"} />
        <Row label="Active node" value={status.primaryNodeId ?? "—"} />
        <Row label="Cluster" value={status.clusterId ?? "—"} />
        <Row
          label="Operation"
          value={status.operation ? `${status.operation.kind} · ${status.operation.stage}` : "None"}
        />
        <Row label="Automatic failover" value="Off — needs fencing or quorum" />
        {status.members.length > 0 ? (
          <div className="flex flex-wrap gap-2 py-2">
            {status.members.map((member) => (
              <Chip key={member} tone={member === status.primaryNodeId ? "ok" : member === status.nodeId ? "info" : "off"}>
                {member === status.nodeId ? "This node" : member.slice(0, 8)}
                {member === status.primaryNodeId ? " · active" : ""}
              </Chip>
            ))}
          </div>
        ) : null}
      </section>
      <HaActions status={status} onRefresh={() => void query.refetch()} />
    </div>
  );
}
