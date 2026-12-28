#!/usr/bin/env bash
# Local administrator recovery after a cross-server restore; never public HTTP.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ "$(id -u)" != 0 ]; then echo "Run as the local administrator (sudo)." >&2; exit 1; fi
if [ "$#" != 2 ]; then echo "Usage: sudo bash scripts/restore-authenticator.sh /path/to/settings.homeio username" >&2; exit 1; fi
FILE="$1"
if [[ "$FILE" != /* ]]; then FILE="$(pwd)/$FILE"; fi
USERNAME="$2"
if [ ! -f "$ROOT/.env" ]; then echo "Homeio's native installation environment file is missing." >&2; exit 1; fi
if [ ! -f "$ROOT/dist-server/lib/server/modules/auth/totp-recovery.js" ]; then echo "Install a Homeio build that includes authenticator recovery." >&2; exit 1; fi
echo "Restore the original authenticator for '$USERNAME' from the encrypted settings export."
echo "This revokes the account's sessions and replaces its recovery codes. Its password stays unchanged."
read -rsp "Password of the settings file: " PASSWORD; echo
read -rsp "Current 6-digit code from the original authenticator app: " CODE; echo
cd "$ROOT"
printf '%s\n%s\n' "$PASSWORD" "$CODE" | env -u DATABASE_URL -u AUTH_SESSION_SECRET -u AUTH_TOTP_ENCRYPTION_KEY node --conditions=react-server --env-file="$ROOT/.env" dist-server/lib/server/modules/auth/totp-recovery.js "$FILE" "$USERNAME"
