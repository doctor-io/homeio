# Native high availability (manual active/passive)

Status: **development prototype, not production-ready.** Do not replace an
existing failover setup with this until the two-host acceptance tests in
`docs/HA-PROGRESS.md` pass on your hardware. Keep independent backups; HA
replication is not a backup.

## Model

- Opt-in, off by default. Single-node installs are unaffected.
- Minimum two nodes for HA; additional members can join sequentially.
- One authoritative writer. The standby keeps verified checkpoints and does
  not run protected apps, shared jobs, or the app Cloudflare tunnel.
- **Manual failover first.** Promotion requires a signed handoff grant from
  the current primary after quiesce + final verified checkpoint. A missing
  heartbeat never promotes a standby: automatic failover stays disabled
  until a safe fencing/quorum design exists, because a two-node cluster
  cannot distinguish a dead server from a network partition by heartbeat.
- A returning former primary is quarantined until reverse replication from
  the new active node is verified. Divergent data is preserved, never
  silently overwritten.
- LAN preferred; Tailscale/private VPN addresses are supported as literal
  private endpoints. No mandatory paid services or extra containers.

## Enable (each node)

```bash
HOMEIO_HA_ENABLED=true
HOMEIO_HA_STATE_DIR=/var/lib/homeio/ha
```

The state directory must be private (0700), node-local, and outside every
replicated and backup root. It holds node identity, cluster state, the
enrollment marker, peer trust, audit ring, checkpoint journal and staging
spools. Never copy it between nodes and never restore it from backup to
claim ownership: a clustered primary must verify ownership against a peer
after reboot, and mismatched state/marker blocks shared writers.

Restart Homeio, then open **Settings → High availability**.

## Isolated Docker enrollment lab

Use a checkout of the HA feature branch and Docker Compose v2. This is a
**disposable test setup**, not a production installer. It uses separate named
volumes, dynamically generated database passwords, two loopback-only web
ports (12046 and 12047), and no host Docker socket or user-data mount.

```bash
bash scripts/ha-test-lab.sh local
```

This builds the image once, using Buildx when available, starts both nodes and
databases, waits for health checks, verifies OpenSSL/Python, and prints each
node's private IP. Use the primary's private container IP when generating a
join code, not the Windows browser address. Register an independent admin
account on each node. The lab does not connect to existing Homeio deployments.
Run `bash scripts/ha-test-lab.sh status` to inspect it or
`bash scripts/ha-test-lab.sh stop` to stop it without deleting volumes.

When the HA test-image workflow has successfully built, scanned and published
a commit-specific image, use the following instead of compiling locally (set
the image to the actual published tag or digest):

```bash
export HOMEIO_HA_TEST_IMAGE=ghcr.io/albinpraveen/homeio-ha-test:<verified-commit-sha>
bash scripts/ha-test-lab.sh pull
```

After pulling, keep the same image variable when restarting the lab. The
workflow does not publish stable/latest or upstream release tags. The smoke
test verifies installation and runtime prerequisites, not data takeover.
Neither this lab nor a successful image build proves production readiness.

## Create and join

1. On the current server: **Create cluster on this node** (password
   re-authentication required). It becomes the single-member primary.
2. Enter this node's LAN/Tailscale address and create a join code. The code
   is single-use, expires in 10 minutes, and is a secret.
3. On the standby (HA enabled, standalone): paste the join code and join.
   This is provisional only.
4. Admission still requires a fresh preflight/compatibility report approved
   on both nodes, the signed admission receipt, and the standby's signed
   acknowledgment. Membership, replication and failover controls stay
   blocked until admission and a verified checkpoint complete.

## Failover / failback (planned)

Planned switchover sequence: prepare → quiesce workloads and ingress →
final consistent checkpoint (encrypted DB bundle + verified file datasets)
→ standby commits checkpoint → source records isolation → signed grant →
standby promotes in two durable steps → activation → signed ack → source
records committed and stays quarantined. Failback is the same flow in
reverse after reverse replication; stale data never overwrites newer data.

If the primary is unreachable, there is **no force-promote button**.
Promotion then requires genuine fencing or independently verified isolation
proving the old primary cannot restart protected workloads.

## Safety behaviour

- Standby/quarantined/unverified nodes: protected app lifecycle (except
  stop), Cloudflare tunnel activation, scheduled tasks, auto-update, health
  restarts, photo workers, backup scheduling and similar shared writers are
  blocked; node-local management and metrics keep running.
- Incomplete or unverified checkpoints are never activated. The database
  restores into an isolated staging database first.
- Node identities, session secrets and active sessions are never replicated.
  Account/TOTP/integration secrets are re-encrypted with the destination
  node's own keys.
- Unsupported workloads block replication instead of being silently copied.

## Recovery

- Interrupted operation: shared writers stay blocked. Do not delete state,
  marker, journal or staged data; reconcile from the audit ring and
  `docs/HA-PROGRESS.md`, or complete the handoff.
- Failed checkpoint: pending journal and staged bytes are retained for
  inspection; discarding a pending checkpoint is an explicit operator
  action and never touches committed history.
- Divergent former primary: preserved for manual recovery; reverse-sync
  from the authoritative node before any failback.

## Not yet proven

Two-host LAN/Tailscale, Docker restart-policy fencing on real hosts, power
failure at each handoff stage, app-specific consistency (Nextcloud, Immich,
Vaultwarden, Jellyfin, Open WebUI, MySpeed), resource overhead benchmarks,
and maintainer UI mockup approval for an upstream PR. See the acceptance
matrix in `docs/HA-TEST-MATRIX.md` (H items are the exact two-host steps).
