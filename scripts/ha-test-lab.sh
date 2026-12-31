#!/usr/bin/env bash
# Local test only. Never mount host Docker or real user data into this lab.
set -euo pipefail
cd "$(dirname "$0")/.."

mode="${1:-local}"
case "$mode" in local|pull|start|verify|status|stop) ;; *)
  echo "Usage: $0 {local|pull|start|verify|status|stop}" >&2; exit 2 ;;
esac
docker compose version >/dev/null
envfile=.env.ha-test
# Preserve credentials across restarts and avoid writing them to stdout.
if [[ ! -f "$envfile" ]]; then
  if [[ "$mode" == status || "$mode" == stop ]]; then
    echo "No HA test lab is configured."; exit 0
  fi
  (umask 077; set -o noclobber
    printf 'HA_PRIMARY_PASSWORD=%s\nHA_STANDBY_PASSWORD=%s\n' \
      "$(od -An -v -tx1 -N32 /dev/urandom | tr -d ' \n')" \
      "$(od -An -v -tx1 -N32 /dev/urandom | tr -d ' \n')" > "$envfile")
fi
chmod 600 "$envfile"
dc() { docker compose -p homeio-ha-test --env-file "$envfile" -f compose.ha-test.yml "$@"; }
case "$mode" in
  status) dc ps -a; exit ;;
  stop) dc down; exit ;;
  local)
    export HOMEIO_HA_TEST_IMAGE=homeio-ha-lab:ha-test
    if docker buildx version >/dev/null 2>&1; then
      docker buildx build --load -t "$HOMEIO_HA_TEST_IMAGE" .
    else
      echo "Buildx unavailable; using the slower local Docker builder."
      docker build -t "$HOMEIO_HA_TEST_IMAGE" .
    fi ;;
  pull)
    : "${HOMEIO_HA_TEST_IMAGE:?Set HOMEIO_HA_TEST_IMAGE to a verified HA test image tag or digest}"
    dc pull ;;
  start|verify)
    # Reuse an already built or pulled image without rebuilding.
    docker image inspect "${HOMEIO_HA_TEST_IMAGE:-homeio-ha-lab:ha-test}" >/dev/null ;;
esac

# Preserve failure evidence before the CI cleanup removes the containers.
diagnose() {
  local result=$?
  if (( result != 0 )); then
    dc ps -a || true
    dc logs --no-color --tail=80 primary standby primary-db standby-db \
      | sed -E 's#postgres(ql)?://[^[:space:]]+#[redacted database URL]#g' || true
  fi
}
trap diagnose EXIT
dc up -d --wait --wait-timeout 180
for service in primary standby; do
  dc exec -T "$service" sh -c 'openssl version && python3 --version'
  id="$(dc ps -q "$service")"
  ip="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$id")"
  printf '%s private lab IP: %s\n' "$service" "$ip"
done
dc ps
# Read actual published ports (including Compose env-file overrides).
primary_address="$(dc port primary 3000)"
standby_address="$(dc port standby 3000)"
[[ "$primary_address" =~ ^127\.0\.0\.1:[0-9]+$ && "$standby_address" =~ ^127\.0\.0\.1:[0-9]+$ ]] || {
  echo "HA lab must publish only on IPv4 loopback." >&2; exit 1;
}
printf 'Primary: http://%s\nStandby: http://%s\n' "$primary_address" "$standby_address"
echo "Enrollment test only: application takeover, fencing and production HA remain unverified."

if [[ "$mode" == verify ]]; then
  # Fresh lab only: registration deliberately fails if a user already exists.
  primary_id="$(dc ps -q primary)"
  primary_ip="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$primary_id")"
  HA_SMOKE_PRIMARY_IP="$primary_ip" HA_SMOKE_PRIMARY_URL="http://$primary_address" HA_SMOKE_STANDBY_URL="http://$standby_address" node --input-type=module <<'JS'
import { execFileSync } from "node:child_process";
import { runEnrollmentSmoke } from "./scripts/ha-test-enrollment.mjs";
const compose = ["compose", "-p", "homeio-ha-test", "--env-file", ".env.ha-test", "-f", "compose.ha-test.yml"];
await runEnrollmentSmoke({
  primaryUrl: process.env.HA_SMOKE_PRIMARY_URL,
  standbyUrl: process.env.HA_SMOKE_STANDBY_URL,
  endpoint: { host: process.env.HA_SMOKE_PRIMARY_IP, port: 47821 },
  restart: () => {
    execFileSync("docker", [...compose, "restart", "primary", "standby"], { stdio: "inherit" });
    execFileSync("docker", [...compose, "up", "-d", "--wait", "--wait-timeout", "180"], { stdio: "inherit" });
  },
});
JS
fi
