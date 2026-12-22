#!/usr/bin/env bash
# Homeio factory reset
#
# Wipes all application state and user data, then reboots the machine into a
# clean installation. This script is scheduled as a transient systemd unit by
# power-service.ts and must never be run interactively.
#
# Required environment variables (injected via systemd-run --setenv):
#   DATABASE_URL                PostgreSQL connection string
#   HOMEIO_RESET_DATA_ROOT      Homeio's own state  (e.g. /var/lib/home-server)
#   HOMEIO_RESET_FILES_ROOT     The user's files and backups  (e.g. /DATA)
#   HOMEIO_RESET_APP_DATA_ROOT  App data  (e.g. /DATA/AppData)
#   HOMEIO_RESET_STACKS_ROOT    Path to the Docker Compose stacks root
#   HOMEIO_RESET_STORE_CONFIG_ROOT  Path to the app store registry directory
#   HOMEIO_RESET_WORKDIR        Working directory of the Homeio application
#   HOMEIO_RESET_NPM_BIN        Absolute path to the npm binary
#
# Subdirectories recreated in step 6 must stay in sync with
# DATA_SUBDIRECTORIES in lib/server/storage/data-root.ts.

# -uo pipefail: fail on unbound vars and pipe errors.
# -e is intentionally omitted: individual step failures are logged but do not
# abort the reset — the machine must always reach the reboot step.
set -uo pipefail

FACTORY_RESET_LOG='/var/log/homeio-factory-reset.log'

sleep 2

mkdir -p "$(dirname "${FACTORY_RESET_LOG}")"
exec >> "${FACTORY_RESET_LOG}" 2>&1

echo "[$(date -Is)] Starting Homeio factory reset"

# ── Validate required env vars ────────────────────────────────────────────────
: "${DATABASE_URL:?DATABASE_URL is required}"
: "${HOMEIO_RESET_DATA_ROOT:?HOMEIO_RESET_DATA_ROOT is required}"
: "${HOMEIO_RESET_FILES_ROOT:?HOMEIO_RESET_FILES_ROOT is required}"
: "${HOMEIO_RESET_APP_DATA_ROOT:?HOMEIO_RESET_APP_DATA_ROOT is required}"
: "${HOMEIO_RESET_STACKS_ROOT:?HOMEIO_RESET_STACKS_ROOT is required}"
: "${HOMEIO_RESET_STORE_CONFIG_ROOT:?HOMEIO_RESET_STORE_CONFIG_ROOT is required}"
: "${HOMEIO_RESET_WORKDIR:?HOMEIO_RESET_WORKDIR is required}"
: "${HOMEIO_RESET_NPM_BIN:?HOMEIO_RESET_NPM_BIN is required}"

cd "${HOMEIO_RESET_WORKDIR}"
export DATABASE_URL

# ── Step 1: Stop the application ──────────────────────────────────────────────
systemctl stop home-server.service || true

# ── Step 2: Reset the database (before any destructive file ops) ──────────────
# Running db:reset first ensures the DB is wiped even if the data root is later
# inaccessible. Failure is logged but does not abort — we keep going.
echo "[$(date -Is)] Resetting database"
"${HOMEIO_RESET_NPM_BIN}" run db:reset --silent \
  && echo "[$(date -Is)] Database reset OK" \
  || echo "[$(date -Is)] WARNING: database reset failed, continuing"

# ── Step 3: Remove stacks root ────────────────────────────────────────────────
# STORE_STACKS_ROOT may live outside the data root (e.g. /var/lib/home-server/stacks).
# Removing it explicitly ensures no orphaned compose files survive the wipe.
rm -rf "${HOMEIO_RESET_STACKS_ROOT}" || true

# ── Step 3b: Remove the app store registry ────────────────────────────────────
# The registry (added catalog sources and their checkouts) lives beside the
# stacks rather than under the data root, so wiping the data root left every
# store the user had added standing — a "factory" install that still knew about
# third-party catalogs.
rm -rf "${HOMEIO_RESET_STORE_CONFIG_ROOT}" || true

# ── Step 4: Docker cleanup ────────────────────────────────────────────────────
if command -v docker >/dev/null 2>&1; then
  # Stopped, not killed: it closes its tunnel on the host as it goes.
  docker stop homeio-vpn                                                    || true
  docker ps -aq | xargs -r docker rm -f                                    || true
  docker volume ls -q | xargs -r docker volume rm -f                       || true
  docker network ls --format '{{.Name}}' \
    | grep -vxE 'bridge|host|none' \
    | xargs -r docker network rm                                            || true
  docker images -aq | sort -u | xargs -r docker rmi -f                     || true
  docker builder prune -af                                                  || true
  docker system prune -af --volumes                                         || true
fi

# ── Step 4b: Leave the tailnet ────────────────────────────────────────────────
# Tailscale is a host package, so no amount of Docker or data-root cleanup
# touches it: without this the reset machine comes back up still registered on
# the owner's tailnet, holding the node key it had before. The package itself is
# left installed — removing it is distro-specific and reinstalling is one click.
if command -v tailscale >/dev/null 2>&1; then
  tailscale logout                                                          || true
  systemctl disable --now tailscaled                                        || true
  rm -rf /var/lib/tailscale                                                 || true
fi

# ── Step 5: Wipe the data ─────────────────────────────────────────────────────
# Three folders, often nested: the user's files and backups (/DATA), app data
# (/DATA/AppData), and Homeio's own state beside the stacks. On a script install
# that last one is /var/lib/home-server: wiping it alone left /DATA whole.
#
# Everything inside goes, but not the folder itself, so the mount point survives
# if it is a separate partition. Drives and network shares mounted inside are
# left alone: rm -rf followed them and emptied the NAS.
roots=("${HOMEIO_RESET_DATA_ROOT}" "${HOMEIO_RESET_FILES_ROOT}" "${HOMEIO_RESET_APP_DATA_ROOT}")

keep=()
while read -r _ mount_point _; do
  mount_point="$(printf '%b' "${mount_point}")" # \040 is a space
  for root in "${roots[@]}"; do
    # One of the three on a disk of its own is Homeio's, not a drive to spare.
    [ "${mount_point}" = "${root}" ] && continue 2
  done
  keep+=(-path "$(printf '%s' "${mount_point}" | sed 's/[][\\*?]/\\&/g')" -prune -o)
done < /proc/mounts

clear_tree() {
  find "$1" -mindepth 1 -xdev "${keep[@]}" ! -type d -exec rm -f {} + || true
  find "$1" -mindepth 1 -xdev "${keep[@]}" -type d -print0 \
    | LC_ALL=C sort -rz | xargs -0 rmdir 2>/dev/null || true
}

for root in "${roots[@]}"; do
  # Not a `case` with "${root%/}"/*: bash 5.2 does not match "/" with it.
  if [[ "${HOMEIO_RESET_WORKDIR}/" == "${root%/}/"* ]]; then
    echo "[$(date -Is)] WARNING: ${root} holds the system or Homeio itself, not wiped"
    continue
  fi
  if [ -d "${root}" ]; then clear_tree "${root}"; fi
  echo "[$(date -Is)] Wiped ${root}"
done

# ── Step 6: Recreate fresh-install directory structure ────────────────────────
# Mirrors DATA_SUBDIRECTORIES in lib/server/storage/data-root.ts.
for root in "${HOMEIO_RESET_DATA_ROOT}" "${HOMEIO_RESET_FILES_ROOT}"; do
  mkdir -p "${root}"/{AppData,Documents,Media,Download,.Shared,.Network,.Trash}
done
mkdir -p "${HOMEIO_RESET_APP_DATA_ROOT}"

echo "[$(date -Is)] Factory reset complete; rebooting"

# ── Step 7: Reboot ────────────────────────────────────────────────────────────
systemctl reboot
