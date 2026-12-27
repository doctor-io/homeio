#!/usr/bin/env bash
set -Eeuo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
NC='\033[0m'

SCRIPT_NAME="update.sh"
HOMEIO_VERBOSE="${HOMEIO_VERBOSE:-false}"

APP_NAME="home-server"
INSTALL_DIR="${HOMEIO_INSTALL_DIR:-/opt/home-server}"
ENV_FILE="${HOMEIO_ENV_FILE:-${INSTALL_DIR}/.env}"
SERVICE_NAME="${HOMEIO_SERVICE_NAME:-home-server}"
DBUS_SERVICE_NAME="${HOMEIO_DBUS_SERVICE_NAME:-home-server-dbus}"
UPLOAD_SERVICE_NAME="${HOMEIO_UPLOAD_SERVICE_NAME:-home-server-upload}"
NGINX_SITE_NAME="${HOMEIO_NGINX_SITE_NAME:-home-server}"
# The ports chosen at install are only written down in .env and in the nginx site.
# Without reading them back, an update moved Homeio to port 80 and its address stopped working.
CURRENT_APP_PORT="$(sed -n 's/^PORT="\{0,1\}\([0-9][0-9]*\)"\{0,1\}[[:space:]]*$/\1/p' "${ENV_FILE}" 2>/dev/null | head -n 1 || true)"
CURRENT_PUBLIC_PORT="$(sed -n 's/^[[:space:]]*listen[[:space:]][[:space:]]*\([0-9][0-9]*\)[[:space:];].*/\1/p' "/etc/nginx/sites-available/${NGINX_SITE_NAME}.conf" 2>/dev/null | head -n 1 || true)"
APP_PORT="${HOMEIO_APP_PORT:-${HOMEIO_PORT:-${CURRENT_APP_PORT:-12026}}}"
PUBLIC_PORT="${HOMEIO_PUBLIC_PORT:-${CURRENT_PUBLIC_PORT:-80}}"
REPO_URL="${HOMEIO_REPO_URL:-https://github.com/doctor-io/homeio.git}"
REPO_BRANCH="${HOMEIO_REPO_BRANCH:-main}"

# The tarball install path is gone; a pinned version is now a git tag.
if [[ -n "${HOMEIO_RELEASE_TAG:-}" || -n "${HOMEIO_RELEASE_TARBALL_URL:-}" ]]; then
	echo "[!] HOMEIO_RELEASE_TAG and HOMEIO_RELEASE_TARBALL_URL are no longer supported." >&2
	echo "[!] Homeio installs with git. To pin a version, set HOMEIO_REPO_BRANCH to its tag, for example HOMEIO_REPO_BRANCH=v1.10.0." >&2
	exit 1
fi
GO_VERSION="${GO_VERSION:-1.23.4}"

# SHA-256 of drizzle/0000_slippery_black_queen.sql — used to seed the migration journal
# for legacy installs that were bootstrapped with drizzle push (no __drizzle_migrations table).
BASELINE_MIGRATION_HASH="e10db77d840d8dc1f42a13ee9de57615a2fb7c46d9525e0d1e7a7f42dee72eaf"
BASELINE_MIGRATION_TS="1776413023965"

HOMEIO_CREATE_BACKUP="${HOMEIO_CREATE_BACKUP:-true}"
HOMEIO_BACKUP_ROOT="${HOMEIO_BACKUP_ROOT:-/var/backups/home-server/releases}"
HOMEIO_HEALTHCHECK_URL="${HOMEIO_HEALTHCHECK_URL:-http://127.0.0.1:${APP_PORT}/api/health}"
HOMEIO_HEALTHCHECK_RETRIES="${HOMEIO_HEALTHCHECK_RETRIES:-60}"
HOMEIO_HEALTHCHECK_DELAY_SEC="${HOMEIO_HEALTHCHECK_DELAY_SEC:-3}"

SERVICE_UNIT="${SERVICE_NAME}"
if [[ "${SERVICE_UNIT}" != *.service ]]; then
	SERVICE_UNIT="${SERVICE_UNIT}.service"
fi

DBUS_SERVICE_UNIT="${DBUS_SERVICE_NAME}"
if [[ "${DBUS_SERVICE_UNIT}" != *.service ]]; then
	DBUS_SERVICE_UNIT="${DBUS_SERVICE_UNIT}.service"
fi

UPLOAD_SERVICE_UNIT="${UPLOAD_SERVICE_NAME}"
if [[ "${UPLOAD_SERVICE_UNIT}" != *.service ]]; then
	UPLOAD_SERVICE_UNIT="${UPLOAD_SERVICE_UNIT}.service"
fi

# The version whose system part (packages, nginx, units) this machine has.
# Homeio compares it with its own version at start: an update run by an older
# updater (1.x runs its own copy) leaves it behind, and Homeio then runs this
# script with --system-only once to catch up.
SYSTEM_VERSION_FILE="${HOMEIO_SYSTEM_VERSION_FILE:-/var/lib/home-server/system-version}"
UPDATE_LOCK_FILE="${HOMEIO_UPDATE_LOCK_FILE:-/run/lock/homeio-update.lock}"
# Present only while an update runs. See install_update_resume_unit.
UPDATE_RESUME_FILE="${HOMEIO_UPDATE_RESUME_FILE:-/var/lib/home-server/update-resume}"
UPDATE_LOG_FILE="${HOMEIO_UPDATE_LOG_PATH:-/var/log/homeio-self-update.log}"

BACKUP_DIR=""
PREVIOUS_GIT_REV=""
ROLLBACK_READY="false"
ROLLBACK_DONE="false"
PREVIOUS_LOCK_HASH=""
# The working version, kept until the new one answers (inside INSTALL_DIR: same disk).
PREVIOUS_DIR="${INSTALL_DIR}/.previous"
NEW_LOCK_HASH=""

print_status() { echo -e "${GREEN}[+]${NC} $1"; }
print_error() { echo -e "${RED}[!]${NC} $1" >&2; }
print_warn() { echo -e "${YELLOW}[*]${NC} $1"; }

command_exists() {
	command -v "$1" >/dev/null 2>&1
}

detect_arch() {
	case "$(uname -m)" in
		x86_64)
			echo "x64"
			;;
		aarch64)
			echo "arm64"
			;;
		*)
			print_error "Unsupported architecture: $(uname -m). Supported: x86_64, aarch64."
			exit 1
			;;
	esac
}

# The tag of the release GitHub marks as Latest, or nothing when it cannot be
# read (offline, rate-limited, no release yet). Never fails.
latest_release_tag() {
	local repo_path="${REPO_URL#https://github.com/}"
	repo_path="${repo_path%.git}"
	local json tag
	json="$(curl -fsSL --max-time 20 -H "Accept: application/vnd.github+json" \
		"https://api.github.com/repos/${repo_path}/releases/latest" 2>/dev/null)" || return 0
	tag="$(printf '%s\n' "${json}" | sed -n 's/^[[:space:]]*"tag_name":[[:space:]]*"\([^"]*\)".*/\1/p')"
	if [[ "${tag}" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
		printf '%s\n' "${tag}"
	fi
}

# The newest version on the Beta channel, stable versions included, or nothing.
latest_beta_tag() {
	local repo_path="${REPO_URL#https://github.com/}"
	repo_path="${repo_path%.git}"
	local json
	json="$(curl -fsSL --max-time 20 -H "Accept: application/vnd.github+json" \
		"https://api.github.com/repos/${repo_path}/releases?per_page=100" 2>/dev/null)" || return 0
	# sort -V puts 2.2.0~beta.4 before 2.2.0, but 2.2.0-beta.4 after it.
	printf '%s\n' "${json}" \
		| sed -n 's/^[[:space:]]*"tag_name":[[:space:]]*"\(v\{0,1\}[0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\(-[0-9A-Za-z.-]*\)\{0,1\}\)".*/\1/p' \
		| sed 's/-/~/' | sort -V | tail -n 1 | sed 's/~/-/'
}

# The channel chosen in Settings. A beta build follows Beta whatever is saved, as in the app.
follows_beta() {
	grep -qE '^  "version": "[^"]*-' "${INSTALL_DIR}/package.json" 2>/dev/null && return 0
	[[ -f "${ENV_FILE}" ]] || return 1
	local channel
	channel="$(set -a && source "${ENV_FILE}" && psql "${DATABASE_URL}" -Atqc "SELECT update_channel FROM settings WHERE id = 'singleton'" 2>/dev/null)" || return 1
	[[ "${channel}" == "beta" ]]
}

# Without HOMEIO_REPO_BRANCH, install the latest published release rather than
# whatever main holds between a merge and its release. git fetches a tag the
# same way as a branch.
resolve_repo_ref() {
	[[ -n "${HOMEIO_REPO_BRANCH:-}" ]] && return 0
	local tag
	if follows_beta; then
		tag="$(latest_beta_tag)"
		if [[ -z "${tag}" ]]; then
			# main is older than a beta: its code does not know this database.
			print_error "Could not read the latest beta from GitHub. Nothing was changed; try again later."
			exit 1
		fi
		REPO_BRANCH="${tag}"
		print_status "Latest version on the Beta channel: ${tag}"
		return 0
	fi
	tag="$(latest_release_tag)"
	if [[ -n "${tag}" ]]; then
		REPO_BRANCH="${tag}"
		print_status "Latest release: ${tag}"
	else
		print_warn "Could not read the latest release from GitHub; using the ${REPO_BRANCH} branch."
	fi
}

require_root() {
	[[ "${EUID}" -eq 0 ]] || { print_error "Run this script as root (for example: sudo bash ${SCRIPT_NAME})."; exit 1; }
}

hash_file() {
	local file="${1}"
	[[ -f "${file}" ]] || return 0
	sha256sum "${file}" | awk '{print $1}'
}

check_prerequisites() {
	print_status "Checking prerequisites..."
	command_exists apt-get || { print_error "apt-get is required."; exit 1; }
	command_exists systemctl || { print_error "systemd is required but systemctl is not available."; exit 1; }
	command_exists rsync || { print_error "rsync is required."; exit 1; }
	command_exists curl || { print_error "curl is required."; exit 1; }
	command_exists npm || { print_error "npm is required."; exit 1; }

	[[ -d "${INSTALL_DIR}" ]] || { print_error "Install directory not found: ${INSTALL_DIR}"; exit 1; }
	[[ -f "${ENV_FILE}" ]] || { print_error "Environment file not found: ${ENV_FILE}"; exit 1; }
}

# Debian 12+ no longer ships rsyslog, so /var/log/auth.log does not exist and
# fail2ban's default backend aborts on the sshd jail. Read the journal instead.
# Kept apart from jail.d/homeio.local, which the app rewrites from Settings.
configure_fail2ban_backend() {
	mkdir -p /etc/fail2ban/jail.d
	cat > /etc/fail2ban/jail.d/00-homeio-backend.local <<'CONF'
[DEFAULT]
backend = systemd

[sshd]
backend = systemd
CONF
}

# smartctl is what lets Monitor and Settings say whether a disk is healthy
# (systeminformation reads SMART through it). Without recommends: those pull
# in a mail server. In a container there is no raw disk to read and smartd
# would only fail at every boot, so it is turned off there.
ensure_disk_health_tool() {
	if ! command_exists smartctl; then
		print_status "Installing smartmontools (disk health)..."
		apt-get update -qq >/dev/null 2>&1 || true
		apt-get install -y -qq --no-install-recommends smartmontools >/dev/null 2>&1 || {
			print_warn "Could not install smartmontools; disk health will show as unknown."
			return 0
		}
	fi
	if systemd-detect-virt --container --quiet 2>/dev/null; then
		systemctl disable --now smartd >/dev/null 2>&1 || true
	fi
}

# Files downloads a folder as a zip by streaming `zip -r -`; older installs
# never got the binary.
ensure_zip_tool() {
	command_exists zip && return 0
	print_status "Installing zip (folder downloads)..."
	apt-get update -qq >/dev/null 2>&1 || true
	apt-get install -y -qq --no-install-recommends zip >/dev/null 2>&1 ||
		print_warn "Could not install zip; downloading a folder will fail."
}

# setfacl lets share logins write in shared folders.
ensure_acl_tool() {
	command_exists setfacl && return 0
	print_status "Installing acl (writable shared folders)..."
	apt-get update -qq >/dev/null 2>&1 || true
	apt-get install -y -qq --no-install-recommends acl >/dev/null 2>&1 ||
		print_warn "Could not install acl; shared folders stay read-only over SMB."
}

# Photos and Files show an iPhone's HEIC pictures through heif-convert. Ubuntu
# and Debian 13 ship the decoder itself in a package of its own.
ensure_heic_tool() {
	local plugin="libheif-plugin-libde265"
	if command_exists heif-convert; then
		dpkg-query -W -f='${Status}' "${plugin}" 2>/dev/null | grep -q "install ok installed" && return 0
		apt-cache show "${plugin}" >/dev/null 2>&1 || return 0
	fi
	print_status "Installing the HEIC photo decoder..."
	apt-get update -qq >/dev/null 2>&1 || true
	local packages=(libheif-examples)
	apt-cache show "${plugin}" >/dev/null 2>&1 && packages+=("${plugin}")
	apt-get install -y -qq --no-install-recommends "${packages[@]}" >/dev/null 2>&1 ||
		print_warn "Could not install the HEIC decoder; iPhone photos in HEIC will have no preview."
}

# Machines (virtual machines) run on libvirt + QEMU. Only where the server can
# actually run them: hardware virtualization present, not inside a container.
# Without recommends: those pull in a desktop's worth of packages.
ensure_machines_tools() {
	[[ -e /dev/kvm ]] || return 0
	systemd-detect-virt --container --quiet 2>/dev/null && return 0
	local packages=(qemu-utils libvirt-daemon-system libvirt-clients xz-utils ipxe-qemu)
	if [[ "$(uname -m)" == "aarch64" ]]; then
		packages+=(qemu-system-arm qemu-efi-aarch64)
	else
		packages+=(qemu-system-x86 ovmf swtpm swtpm-tools)
	fi
	local missing=()
	local p
	for p in "${packages[@]}"; do
		dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -q "install ok installed" || missing+=("$p")
	done
	if (( ${#missing[@]} > 0 )); then
		print_status "Installing virtual machine tools (Machines)..."
		apt-get update -qq >/dev/null 2>&1 || true
		apt-get install -y -qq --no-install-recommends "${missing[@]}" >/dev/null 2>&1 || {
			print_warn "Could not install the virtual machine tools; Machines will say so."
			return 0
		}
	fi
	systemctl enable --now libvirtd >/dev/null 2>&1 || true
}

ensure_security_dependencies() {
	print_status "Ensuring security dependencies (ufw, fail2ban)..."

	local packages=()
	command_exists ufw || packages+=("ufw")
	command_exists fail2ban-client || packages+=("fail2ban")
	dpkg-query -W -f='${Status}' python3-systemd 2>/dev/null | grep -q "install ok installed" || packages+=("python3-systemd")

	if (( ${#packages[@]} > 0 )); then
		if [[ "${HOMEIO_VERBOSE}" == "true" ]]; then
			apt-get update -y
			apt-get install -y "${packages[@]}"
		else
			apt-get update -qq >/dev/null
			apt-get install -y -qq "${packages[@]}" >/dev/null
		fi
	fi

	configure_fail2ban_backend
	systemctl enable --now fail2ban >/dev/null 2>&1 || true
	systemctl restart fail2ban >/dev/null 2>&1 || true
}

# The network runs on NetworkManager, so systemd-networkd usually has nothing to
# bring up. Its wait-online unit then sat out its two minutes at every start,
# with Docker and Homeio behind it. It still waits when networkd has a network.
skip_unused_network_wait() {
	local drop_in="/etc/systemd/system/systemd-networkd-wait-online.service.d/10-homeio.conf"
	mkdir -p "$(dirname "${drop_in}")"
	cat >"${drop_in}" <<'EOF'
[Unit]
ConditionPathExistsGlob=|/etc/systemd/network/*.network
ConditionPathExistsGlob=|/run/systemd/network/*.network
EOF
	systemctl daemon-reload
}

capture_current_state() {
	PREVIOUS_LOCK_HASH="$(hash_file "${INSTALL_DIR}/package-lock.json" || true)"
	if [[ -d "${INSTALL_DIR}/.git" ]]; then
		PREVIOUS_GIT_REV="$(git -C "${INSTALL_DIR}" rev-parse HEAD || true)"
	fi
}

# Up to 2.1.2 the installer left .env readable by every account on the machine,
# and each release backup kept a copy with the same mode.
protect_env_files() {
	chmod 600 "${ENV_FILE}"
	[[ -d "${HOMEIO_BACKUP_ROOT}" ]] || return 0
	find "${HOMEIO_BACKUP_ROOT}" -mindepth 2 -maxdepth 2 -name ".env" -type f -exec chmod 600 {} +
}

create_backup() {
	if [[ "${HOMEIO_CREATE_BACKUP}" != "true" ]]; then
		print_warn "Skipping code backup (HOMEIO_CREATE_BACKUP=${HOMEIO_CREATE_BACKUP})."
		return
	fi

	local ts
	ts="$(date '+%Y%m%d-%H%M%S')"
	BACKUP_DIR="${HOMEIO_BACKUP_ROOT}/${ts}"
	mkdir -p "${BACKUP_DIR}"

	print_status "Creating backup at ${BACKUP_DIR}..."
	rsync -a \
		--delete \
		--exclude ".git" \
		--exclude "node_modules" \
		--exclude ".next" \
		--exclude ".previous" \
		"${INSTALL_DIR}/" "${BACKUP_DIR}/"
}

# Keeps what the working version was built from, so going back needs neither the
# internet nor a rebuild. npm ci replaces files rather than writing into them,
# so its packages can be hard links; the build is copied. `info` is written
# last: without it the copy is incomplete and is ignored.
keep_previous_version() {
	rm -rf "${PREVIOUS_DIR}"
	[[ -n "${PREVIOUS_GIT_REV}" && -d "${BACKUP_DIR}" && -d "${INSTALL_DIR}/node_modules" && -d "${INSTALL_DIR}/.next" ]] || return 0

	local need free
	need="$(du -sm --exclude=cache "${INSTALL_DIR}/node_modules" "${INSTALL_DIR}/.next" | awk '{sum += $1} END {print sum + 500}')"
	free="$(df -m --output=avail "${INSTALL_DIR}" | tail -n 1 | tr -d ' ')"
	if (( free < need )); then
		# Nothing was touched yet and Homeio still runs; a failed update with no
		# way back would leave it down.
		print_error "Not enough disk space to update safely: ${free} MB free, ${need} MB needed. Free up some space and try again. Nothing was changed."
		exit 1
	fi

	print_status "Keeping the current version aside..."
	if mkdir -p "${PREVIOUS_DIR}" \
		&& cp -al "${INSTALL_DIR}/node_modules" "${PREVIOUS_DIR}/node_modules" \
		&& rsync -a --exclude "/cache" "${INSTALL_DIR}/.next/" "${PREVIOUS_DIR}/next/" \
		&& sync -f "${PREVIOUS_DIR}"; then
		printf '%s\n%s\n' "${PREVIOUS_GIT_REV}" "${BACKUP_DIR}" >"${PREVIOUS_DIR}/info"
	else
		print_warn "Could not keep the current version aside; continuing without it."
		rm -rf "${PREVIOUS_DIR}"
	fi
}

# After a cut, the install directory is half old, half new: what was kept aside
# is the version to go back to, and the packages cannot be trusted.
adopt_interrupted_update() {
	rm -f "${INSTALL_DIR}"/.git/*.lock
	PREVIOUS_LOCK_HASH="interrupted"
	[[ -f "${PREVIOUS_DIR}/info" ]] || return 1
	PREVIOUS_GIT_REV="$(sed -n 1p "${PREVIOUS_DIR}/info")"
	BACKUP_DIR="$(sed -n 2p "${PREVIOUS_DIR}/info")"
	[[ -d "${BACKUP_DIR}" ]]
}

# The server often starts before the router after a power cut.
wait_for_repository() {
	local attempt
	for attempt in {1..12}; do
		timeout 20 git -C "${INSTALL_DIR}" ls-remote --exit-code origin HEAD >/dev/null 2>&1 && return 0
		sleep 5
	done
	print_warn "The update server cannot be reached."
}

deploy_from_git() {
	# Never sit waiting for a username. This script is piped into `sudo bash`
	# with the services already stopped, so a prompt on stdin is an outage that
	# waits for someone to notice it. Fail fast and let the error path roll back.
	#
	# Git prompts for credentials whenever it cannot make sense of the server's
	# answer, which is not always an auth problem: a host whose network mangles
	# git's protocol v2 exchange produces "expected flush after ref listing" and
	# then a username prompt for a public repository. `git config --global
	# http.version HTTP/1.1`, or `protocol.version 0`, fixes that end.
	export GIT_TERMINAL_PROMPT=0

	if [[ -d "${INSTALL_DIR}/.git" ]]; then
		print_status "Updating from git (${REPO_BRANCH})..."
		git -C "${INSTALL_DIR}" fetch --depth=1 origin "${REPO_BRANCH}" --quiet
		git -C "${INSTALL_DIR}" checkout --force FETCH_HEAD --quiet
	else
		print_warn "No git repository at ${INSTALL_DIR}. Cloning fresh copy from ${REPO_URL}..."
		local tmp_dir
		tmp_dir="$(mktemp -d)"
		local clone_branch="${REPO_BRANCH:-main}"
		git clone --depth=1 --branch "${clone_branch}" --quiet "${REPO_URL}" "${tmp_dir}/repo"

		rsync -a \
			--delete \
			--exclude ".git" \
			--exclude "node_modules" \
			--exclude ".next" \
			--exclude ".previous" \
			--exclude ".env" \
			--exclude ".env.local" \
			"${tmp_dir}/repo/" "${INSTALL_DIR}/"

		rm -rf "${tmp_dir}"
		print_status "Fresh clone deployed."
	fi
}

install_dependencies_if_needed() {
	NEW_LOCK_HASH="$(hash_file "${INSTALL_DIR}/package-lock.json" || true)"

	if [[ "${PREVIOUS_LOCK_HASH}" != "${NEW_LOCK_HASH}" || ! -d "${INSTALL_DIR}/node_modules" ]]; then
		print_status "Dependency changes detected. Installing npm dependencies..."
		cd "${INSTALL_DIR}" && npm ci --silent --no-audit --no-fund 1>/dev/null
	else
		print_status "No dependency changes detected. Skipping npm ci."
	fi
}

run_database_migrations() {
	print_status "Syncing database schema..."

	if [[ ! -f "${ENV_FILE}" ]]; then
		print_error "Environment file not found: ${ENV_FILE}. Cannot sync schema."
		exit 1
	fi

	(set -a && source "${ENV_FILE}" && set +a && cd "${INSTALL_DIR}" && npm run db:init) \
		|| { print_error "Database schema sync failed. Rolling back."; exit 1; }

	print_status "Database schema synced successfully."
}

install_go() {
	local arch go_arch
	arch="$(detect_arch)"
	go_arch="amd64"
	[[ "${arch}" == "arm64" ]] && go_arch="arm64"

	if command_exists go; then
		local current
		current="$(go version 2>/dev/null | awk '{print $3}' | sed 's/^go//')"
		if [[ "${current}" == "${GO_VERSION}" ]]; then
			print_status "Go ${GO_VERSION} already installed."
			export PATH="/usr/local/go/bin:${PATH}"
			return
		fi
		print_status "Existing Go ${current} detected; installing Go ${GO_VERSION}."
	fi

	print_status "Installing Go ${GO_VERSION}..."
	local tarball="go${GO_VERSION}.linux-${go_arch}.tar.gz"
	curl -fsSL "https://go.dev/dl/${tarball}" -o "/tmp/${tarball}"
	rm -rf /usr/local/go
	tar -C /usr/local -xzf "/tmp/${tarball}"
	rm -f "/tmp/${tarball}"

	if [[ ! -f /etc/profile.d/go.sh ]]; then
		echo 'export PATH="/usr/local/go/bin:$PATH"' > /etc/profile.d/go.sh
	fi
	export PATH="/usr/local/go/bin:${PATH}"
	print_status "Go ${GO_VERSION} installed."
}

build_upload_server() {
	print_status "Building upload server (Go)..."

	# Go refuses to build without a cache directory, and a transient systemd
	# unit has no HOME to derive one from — that is how an in-app update once
	# left the server stuck on "Applying Homeio update…" forever.
	export HOME="${HOME:-/root}"
	export GOCACHE="${GOCACHE:-${HOME}/.cache/go-build}"
	export GOPATH="${GOPATH:-${HOME}/go}"
	mkdir -p "${GOCACHE}" "${GOPATH}"

	local src="${INSTALL_DIR}/services/upload-server"
	[[ -d "${src}" ]] || { print_error "Upload server source not found at ${src}"; exit 1; }

	mkdir -p "${INSTALL_DIR}/bin"

	local build_log
	build_log="$(mktemp)"
	if ! (cd "${src}" && env HOME="${HOME}" GOCACHE="${GOCACHE}" GOPATH="${GOPATH}" go build -o "${INSTALL_DIR}/bin/upload-server" .) >"${build_log}" 2>&1; then
		print_error "Failed to build upload server."
		print_error "Last output:"
		tail -10 "${build_log}" >&2
		rm -f "${build_log}"
		exit 1
	fi
	rm -f "${build_log}"

	print_status "Upload server built: ${INSTALL_DIR}/bin/upload-server"
}

stop_upload_server() {
	if systemctl cat "${UPLOAD_SERVICE_UNIT}" >/dev/null 2>&1; then
		print_status "Stopping ${UPLOAD_SERVICE_NAME} service..."
		systemctl stop "${UPLOAD_SERVICE_UNIT}" >/dev/null 2>&1 || true
	fi
}

restart_upload_server_service() {
	local unit_file="/etc/systemd/system/${UPLOAD_SERVICE_UNIT}"
	local is_new=false

	[[ ! -f "${unit_file}" ]] && is_new=true

	print_status "Writing ${UPLOAD_SERVICE_NAME} unit file..."
	cat >"${unit_file}" <<EOF
[Unit]
Description=${APP_NAME} Upload Service
After=network.target

[Service]
Type=simple
User=root
EnvironmentFile=${ENV_FILE}
Environment=UPLOAD_SERVER_ADDR=/run/home-server-upload/upload.sock
# A directory of its own: the DBus helper owns /run/home-server (mode 0770), and
# sharing it meant whichever service started last set its mode, and stopping
# either one deleted the other's socket, leaving nginx unable to reach uploads.
RuntimeDirectory=home-server-upload
RuntimeDirectoryMode=0755
ExecStart=${INSTALL_DIR}/bin/upload-server
Restart=always
RestartSec=5
KillMode=process
StandardOutput=journal
StandardError=journal
SyslogIdentifier=${UPLOAD_SERVICE_NAME}

[Install]
WantedBy=multi-user.target
EOF
	systemctl daemon-reload
	if [[ "${is_new}" == "true" ]]; then
		systemctl enable "${UPLOAD_SERVICE_UNIT}"
	fi

	if [[ ! -f "${INSTALL_DIR}/bin/upload-server" ]]; then
		print_warn "Upload server binary not found; skipping service restart."
		return
	fi

	print_status "Restarting ${UPLOAD_SERVICE_NAME} service..."
	systemctl daemon-reload
	systemctl restart "${UPLOAD_SERVICE_UNIT}"

	sleep 1
	if systemctl is-active --quiet "${UPLOAD_SERVICE_UNIT}"; then
		print_status "Upload server service restarted successfully."
	else
		print_warn "Upload server service failed to start. Check: journalctl -u ${UPLOAD_SERVICE_NAME} -n 20"
	fi
}

build_app() {
	print_status "Preparing the application..."
	local build_log
	build_log="$(mktemp)"
	# The tag lets it take the build published with the release (scripts/prebuilt.mjs).
	if ! (cd "${INSTALL_DIR}" && HOMEIO_REPO_BRANCH="${REPO_BRANCH}" npm run build >"${build_log}" 2>&1); then
		print_error "Build failed."
		print_error "Last output:"
		tail -20 "${build_log}" >&2
		rm -f "${build_log}"
		exit 1
	fi
	rm -f "${build_log}"
}

stop_service() {
	print_status "Stopping ${SERVICE_NAME} service..."
	systemctl stop "${SERVICE_UNIT}" >/dev/null 2>&1 || true
}

ensure_service_shutdown_behavior() {
	local unit_name="${SERVICE_UNIT%.service}"
	local drop_in_dir="/etc/systemd/system/${unit_name}.service.d"
	local drop_in_file="${drop_in_dir}/10-shutdown.conf"

	print_status "Ensuring clean ${SERVICE_NAME} shutdown settings..."
	mkdir -p "${drop_in_dir}"
	cat >"${drop_in_file}" <<'EOF'
[Service]
KillMode=control-group
TimeoutStopSec=30s
# Files on a NAS that stops answering each hold a thread; with Node's four, all of Homeio froze.
Environment=UV_THREADPOOL_SIZE=64
EOF

	systemctl daemon-reload
}

start_service() {
	print_status "Starting ${SERVICE_NAME} service..."
	systemctl daemon-reload
	systemctl start "${SERVICE_UNIT}"
}

restart_dbus_helper_service() {
	if ! systemctl cat "${DBUS_SERVICE_UNIT}" >/dev/null 2>&1; then
		print_warn "DBus helper unit ${DBUS_SERVICE_UNIT} not found; skipping helper restart."
		return
	fi

	print_status "Restarting DBus helper service..."
	systemctl daemon-reload
	systemctl enable --now "${DBUS_SERVICE_UNIT}"
	systemctl restart "${DBUS_SERVICE_UNIT}"
}

# Debian ships nginx with 768 connections per worker. Each open Homeio desktop
# holds three live streams, and each stream uses two connections (visitor side
# and Homeio side), so the default caps a server at a few hundred desktops.
# Only these two limits are raised; the rest of nginx.conf is left alone.
tune_nginx_limits() {
	local main_conf="/etc/nginx/nginx.conf"
	local worker_connections=4096
	local worker_rlimit_nofile=16384
	[[ -f "${main_conf}" ]] || return 0

	local current raise_connections=false add_rlimit=false
	current="$(sed -nE 's/^\s*worker_connections\s+([0-9]+);.*/\1/p' "${main_conf}" | head -n1)"
	if [[ -n "${current}" ]] && (( current < worker_connections )); then
		raise_connections=true
	fi
	if ! grep -qE '^\s*worker_rlimit_nofile\s' "${main_conf}"; then
		add_rlimit=true
	fi
	if [[ "${raise_connections}" == false && "${add_rlimit}" == false ]]; then
		return 0
	fi

	cp "${main_conf}" "${main_conf}.homeio-bak"
	if [[ "${raise_connections}" == true ]]; then
		sed -i -E "s/^(\s*worker_connections\s+)[0-9]+;/\1${worker_connections};/" "${main_conf}"
	fi
	if [[ "${add_rlimit}" == true ]]; then
		sed -i -E "/^\s*worker_processes\s/a worker_rlimit_nofile ${worker_rlimit_nofile};" "${main_conf}"
	fi

	if ! nginx -t >/dev/null 2>&1; then
		print_warn "nginx rejected the raised connection limits; keeping its previous settings."
		mv "${main_conf}.homeio-bak" "${main_conf}"
		return 0
	fi
	rm -f "${main_conf}.homeio-bak"
	print_status "nginx now accepts ${worker_connections} connections per worker."
}

configure_reverse_proxy() {
	if ! command_exists nginx; then
		print_warn "nginx is not installed; skipping reverse proxy update."
		return
	fi

	local nginx_conf="/etc/nginx/sites-available/${NGINX_SITE_NAME}.conf"
	local nginx_enabled="/etc/nginx/sites-enabled/${NGINX_SITE_NAME}.conf"
	local maintenance_root="/var/lib/homeio-maintenance"
	local maintenance_file="${maintenance_root}/__homeio_unavailable.html"

	print_status "Configuring nginx reverse proxy on :${PUBLIC_PORT} -> 127.0.0.1:${APP_PORT}..."

	# The page itself ships in the repository, at
	# packages/os/overlay-common/var/lib/homeio-maintenance/. It used to be a
	# heredoc in this script *and* in the other one, and the two had drifted:
	# update.sh overwrote install.sh's copy on the first update, so the
	# installer's version was never seen by anyone and never maintained.
	#
	# The checkout is on disk by the time this runs — the repository sync is a
	# step earlier in both scripts — so it is a copy, not a generated file.
	mkdir -p "${maintenance_root}"
	local maintenance_src="${INSTALL_DIR}/packages/os/overlay-common/var/lib/homeio-maintenance/__homeio_unavailable.html"
	if [[ -f "${maintenance_src}" ]]; then
		cp "${maintenance_src}" "${maintenance_file}"
	else
		# An older checkout predates the file. The page is what a visitor sees
		# while the app restarts, so its absence is cosmetic — nginx falls back
		# to its own 502 — and is not worth failing an install or an update for.
		print_warn "Maintenance page not found at ${maintenance_src}; nginx will serve its default 502."
	fi

	cat >"${nginx_conf}" <<EOF
# Remote access: Caddy on this machine terminates HTTPS and comes in over
# loopback saying so. Anyone else gets the scheme nginx itself saw.
map "\$remote_addr:\$http_x_forwarded_proto" \$homeio_forwarded_proto {
    default \$scheme;
    "127.0.0.1:https" https;
}

# Apps opened from outside go through location / and may use WebSockets. Only
# those requests carry the upgrade; for the rest the header stays empty, which
# keeps the connections to Homeio reusable.
map \$http_upgrade \$homeio_connection {
    default "";
    "~*^websocket\$" upgrade;
}

upstream homeio_backend {
    server 127.0.0.1:${APP_PORT};
    # Idle connections kept per nginx worker for reuse. With too few, every
    # request past the pool opened a fresh connection to Homeio and, at a few
    # hundred desktops, Homeio's accept queue overflowed into 502s.
    keepalive 128;
    # Homeio keeps idle connections open longer than this, so nginx is always
    # the side that closes them (see lib/server/http/keep-alive.ts).
    keepalive_timeout 60s;
}

server {
    listen ${PUBLIC_PORT};
    listen [::]:${PUBLIC_PORT};
    server_name _;

    # Do not advertise the nginx version in responses or error pages.
    server_tokens off;

    client_max_body_size 10G;
    client_body_timeout 7200s;
    client_header_timeout 300s;
    client_body_buffer_size 128k;

    proxy_read_timeout 7200s;
    proxy_send_timeout 7200s;
    proxy_connect_timeout 300s;

    # error_page covers nginx's own 502 when Homeio is down. Upstream errors pass
    # through untouched, so an API's JSON reason (a 502 from the relay) reaches the page.
    error_page 502 503 504 /__homeio_unavailable.html;

    location = /__homeio_unavailable.html {
        root ${maintenance_root};
        default_type text/html;
        add_header Cache-Control "no-store, no-cache, must-revalidate" always;
    }

    # Route file uploads directly to the Go upload server, bypassing Next.js.
    # Next.js still decides who may upload: nginx asks it first, so the session
    # is checked against the database and demo mode blocks uploads like every
    # other write (app/api/v1/files/upload/authorize).
    location = /api/v1/files/upload {
        auth_request /__homeio_upload_authorize;
        error_page 401 = @homeio_upload_unauthorized;
        error_page 403 = @homeio_upload_forbidden;

        # Streamed to disk, so only the disk limits the size of one file.
        client_max_body_size 0;

        proxy_pass http://unix:/run/home-server-upload/upload.sock:/upload;
        proxy_http_version 1.1;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
    }

    location = /__homeio_upload_authorize {
        internal;
        # Checked here too, against the size of the upload being authorized.
        client_max_body_size 0;
        proxy_pass http://homeio_backend/api/v1/files/upload/authorize;
        proxy_http_version 1.1;
        proxy_pass_request_body off;
        proxy_set_header Content-Length "";
        proxy_set_header Content-Type "";
        proxy_set_header Connection "";
        proxy_set_header Host \$http_host;
    }

    location @homeio_upload_unauthorized {
        default_type application/json;
        return 401 '{"error":"Unauthorized"}';
    }

    location @homeio_upload_forbidden {
        default_type application/json;
        return 403 '{"error":"Upload refused: demo mode, or a page from another address than Homeio."}';
    }

    # The Terminal window's shell and the machine consoles run over WebSockets. Everything else
    # drops the Connection header to keep upstream connections alive, which
    # would strip the upgrade, so this path forwards it. \$http_host keeps
    # the port: the server checks it against the page's Origin.
    location ~ ^/api/(terminal|v1/machines/[a-z0-9-]+/console)\$ {
        proxy_pass http://homeio_backend;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$http_host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$homeio_forwarded_proto;
        proxy_buffering off;
    }

    location / {
        proxy_pass http://homeio_backend;
        proxy_http_version 1.1;

        proxy_request_buffering off;
        proxy_buffering off;

        # With the port: Homeio compares it with the page's Origin.
        proxy_set_header Host \$http_host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$homeio_forwarded_proto;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$homeio_connection;

        gzip off;
    }
}
EOF

	ln -sf "${nginx_conf}" "${nginx_enabled}"
	rm -f /etc/nginx/sites-enabled/default >/dev/null 2>&1 || true

	tune_nginx_limits
	nginx -t
	systemctl enable --now nginx
	systemctl reload nginx
}

healthcheck() {
	local attempts=0
	while (( attempts < HOMEIO_HEALTHCHECK_RETRIES )); do
		if curl -fsS --max-time 5 "${HOMEIO_HEALTHCHECK_URL}" >/dev/null; then
			return 0
		fi
		attempts=$((attempts + 1))
		sleep "${HOMEIO_HEALTHCHECK_DELAY_SEC}"
	done

	return 1
}

# A reboot during an update kills it where it stands, often mid-build with
# .next emptied, and its rollback never runs (#106). update.sh leaves a file
# naming the target while it works; at boot this unit finds it and runs the
# update again. Without the file the unit does nothing.
install_update_resume_unit() {
	local resume_file="${HOMEIO_UPDATE_RESUME_FILE:-/var/lib/home-server/update-resume}"
	cat >/etc/systemd/system/homeio-update-resume.service <<EOF
[Unit]
Description=Finish a Homeio update cut off by a restart
ConditionPathExists=${resume_file}
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
Environment=HOME=/root
Environment=PATH=/usr/local/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ExecStart=/bin/bash ${INSTALL_DIR}/scripts/update.sh --resume
TimeoutStartSec=infinity
OOMPolicy=continue

[Install]
WantedBy=multi-user.target
EOF
	systemctl daemon-reload
	systemctl enable homeio-update-resume.service >/dev/null 2>&1
}

rollback_release() {
	trap - ERR
	ROLLBACK_DONE="true"

	print_error "Update failed! Attempting rollback..."
	stop_upload_server
	stop_service

	# First, so that a full disk has room for the files put back below.
	if [[ -f "${PREVIOUS_DIR}/info" ]]; then
		rm -rf "${INSTALL_DIR}/node_modules" "${INSTALL_DIR}/.next"
	fi

	if [[ -n "${BACKUP_DIR}" && -d "${BACKUP_DIR}" ]]; then
		print_status "Restoring backup from ${BACKUP_DIR}..."
		# The backup leaves .git out, so a plain --delete would wipe it and the
		# next update would clone the latest release over a newer database.
		# Point git back at the old revision and keep .git through the restore.
		if [[ -n "${PREVIOUS_GIT_REV}" && -d "${INSTALL_DIR}/.git" ]]; then
			git -C "${INSTALL_DIR}" checkout --force "${PREVIOUS_GIT_REV}" --quiet || true
		fi
		rsync -a --delete --exclude ".git" --exclude "/node_modules" --exclude "/.next" --exclude "/.previous" "${BACKUP_DIR}/" "${INSTALL_DIR}/"
	elif [[ -n "${PREVIOUS_GIT_REV}" && -d "${INSTALL_DIR}/.git" ]]; then
		print_status "Restoring previous git revision ${PREVIOUS_GIT_REV}..."
		git -C "${INSTALL_DIR}" checkout --force "${PREVIOUS_GIT_REV}" --quiet
	else
		print_error "No rollback source available."; exit 1;
	fi

	if [[ -f "${PREVIOUS_DIR}/info" ]]; then
		print_status "Putting the previous version back..."
		cp -al "${PREVIOUS_DIR}/node_modules" "${INSTALL_DIR}/node_modules"
		cp -al "${PREVIOUS_DIR}/next" "${INSTALL_DIR}/.next"
	else
		print_status "Rebuilding application after rollback..."
		cd "${INSTALL_DIR}" && npm ci --no-audit --no-fund
		cd "${INSTALL_DIR}" && npm run build
		build_upload_server || true
	fi
	start_service
	restart_upload_server_service || true

	if healthcheck; then
		print_status "Rollback succeeded."
		rm -rf "${PREVIOUS_DIR}"
	else
		print_error "Rollback failed health check. Manual intervention required."; exit 1;
	fi
}

on_error() {
	local line_no="${1}"
	local exit_code="${2}"
	if [[ "${ROLLBACK_READY}" == "true" && "${ROLLBACK_DONE}" != "true" ]]; then
		print_error "Update failed at line ${line_no} (exit ${exit_code})."
		ROLLBACK_DONE="true"
		# A subshell, so an `exit` inside the rollback still lets the resume
		# file go: a failed update is reported, not retried at every boot.
		( rollback_release ) || true
	fi
	rm -f "${UPDATE_RESUME_FILE}"
	exit "${exit_code}"
}

print_summary() {
	local host primary_ip local_url network_url
	host="$(hostnamectl --static 2>/dev/null || hostname)"
	primary_ip="$(hostname -I 2>/dev/null | awk '{print $1}')"

	if [[ "${PUBLIC_PORT}" == "80" ]]; then
		local_url="http://${host}.local"
	else
		local_url="http://${host}.local:${PUBLIC_PORT}"
	fi

	if [[ -n "${primary_ip}" ]]; then
		if [[ "${PUBLIC_PORT}" == "80" ]]; then
			network_url="http://${primary_ip}"
		else
			network_url="http://${primary_ip}:${PUBLIC_PORT}"
		fi
	fi

	echo ""
	echo -e "${GREEN}╭────────────────────────────────────────────────────╮${NC}"
	echo -e "${GREEN}│         Update Complete!                          │${NC}"
	echo -e "${GREEN}├────────────────────────────────────────────────────┤${NC}"
	echo -e "${GREEN}│${NC}  ${APP_NAME} has been updated successfully!      ${GREEN}│${NC}"
	echo -e "${GREEN}│${NC}                                                  ${GREEN}│${NC}"
	printf "%b\n" "${GREEN}│${NC}  ${BLUE}*${NC} Local:      ${BLUE}${local_url}${NC}"
	if [[ -n "${network_url}" ]]; then
		printf "%b\n" "${GREEN}│${NC}  ${BLUE}*${NC} Network:    ${BLUE}${network_url}${NC}"
	fi
	echo -e "${GREEN}│${NC}                                                  ${GREEN}│${NC}"
	echo -e "${GREEN}╰────────────────────────────────────────────────────╯${NC}"
	echo ""

	echo -e "${BLUE}Manage service:${NC}"
	echo -e "  sudo systemctl [start|stop|restart|status] ${SERVICE_UNIT}"
	echo ""
	echo -e "${BLUE}View logs:${NC}"
	echo -e "  sudo journalctl -u ${SERVICE_UNIT} -f"
	echo -e "  sudo journalctl -u ${DBUS_SERVICE_UNIT} -f"
	echo ""
	echo -e "${BLUE}Health check:${NC}"
	echo -e "  ${HOMEIO_HEALTHCHECK_URL}"
	echo ""
	if [[ -n "${BACKUP_DIR}" && -d "${BACKUP_DIR}" ]]; then
		echo -e "${BLUE}Backup location:${NC}"
		echo -e "  ${BACKUP_DIR}"
		echo ""
	fi
}

installed_version() {
	sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "${INSTALL_DIR}/package.json" | head -n 1
}

mark_system_version() {
	local version
	version="$(installed_version)"
	[[ -n "${version}" ]] || return 0
	mkdir -p "$(dirname "${SYSTEM_VERSION_FILE}")"
	printf '%s\n' "${version}" >"${SYSTEM_VERSION_FILE}"
}

# The system part of an update, for code that is already in place and built:
# what an older updater did not know to do. The app keeps running.
system_only() {
	require_root
	# Homeio starts this as soon as it runs, which is before the install or the
	# update that started Homeio is over. Both change the same files and units:
	# let it finish, then there is usually nothing left to do.
	exec 9>"${UPDATE_LOCK_FILE}"
	if ! flock -n 9; then
		print_status "Waiting for the running install or update to finish..."
		flock 9
		if [[ "$(cat "${SYSTEM_VERSION_FILE}" 2>/dev/null)" == "$(installed_version)" ]]; then
			print_status "The system part is already in place."
			return
		fi
	fi
	protect_env_files
	# Early: on a port other than 80, Homeio refuses changes until nginx passes that port on.
	configure_reverse_proxy
	ensure_service_shutdown_behavior
	install_update_resume_unit
	ensure_security_dependencies
	ensure_disk_health_tool
	ensure_zip_tool
	ensure_acl_tool
	ensure_heic_tool
	ensure_machines_tools
	skip_unused_network_wait
	restart_dbus_helper_service
	restart_upload_server_service
	mark_system_version
	print_status "System part of the update applied."
}

# Run at boot by homeio-update-resume.service: the same update, to the same
# version, as the one a restart cut off.
prepare_resume() {
	require_root
	[[ -f "${UPDATE_RESUME_FILE}" ]] || exit 0
	local ref
	ref="$(head -n 1 "${UPDATE_RESUME_FILE}")"
	if [[ ! "${ref}" =~ ^[0-9A-Za-z._/-]+$ ]]; then
		rm -f "${UPDATE_RESUME_FILE}"
		print_error "Ignoring an unreadable update resume file."; exit 1;
	fi
	exec >>"${UPDATE_LOG_FILE}" 2>&1
	echo "=== homeio update resumed after a restart ==="
	print_warn "An update to ${ref} was cut off by a restart. Running it again."
	export HOMEIO_REPO_BRANCH="${ref}"
	REPO_BRANCH="${ref}"
}

# On a server short of memory, systemd-oomd kills the busiest unit whole. In the
# middle of npm ci that leaves Homeio without its packages and nothing to undo it.
keep_from_memory_killer() {
	systemctl set-property --runtime "$(sed -n 's#^0::.*/##p' /proc/self/cgroup)" ManagedOOMPreference=omit >/dev/null 2>&1 || true
}

main() {
	if [[ "${1:-}" == "--system-only" ]]; then
		system_only
		return
	fi
	[[ "${1:-}" == "--resume" ]] && prepare_resume
	require_root
	# Two updates at once would each undo the other's files.
	exec 9>"${UPDATE_LOCK_FILE}"
	if ! flock -n 9; then
		print_error "Another Homeio update is already running. Wait for it to finish."
		exit 1
	fi
	keep_from_memory_killer
	check_prerequisites
	# Before the rollback trap is armed: a GitHub hiccup only means main is used.
	resolve_repo_ref
	capture_current_state
	protect_env_files
	if [[ "${1:-}" != "--resume" ]] || ! adopt_interrupted_update; then
		create_backup
		[[ "${1:-}" == "--resume" ]] || keep_previous_version
	fi

	ROLLBACK_READY="true"
	trap 'on_error ${LINENO} $?' ERR
	# A step that fails with an explicit `exit 1` (the build, the health check)
	# never fires ERR: without this the update stopped there, Homeio stayed
	# stopped and nothing was rolled back.
	trap 'rc=$?; [[ ${rc} -ne 0 ]] && on_error "${LINENO}" "${rc}"' EXIT

	mkdir -p "$(dirname "${UPDATE_RESUME_FILE}")"
	printf '%s\n' "${REPO_BRANCH}" >"${UPDATE_RESUME_FILE}"
	install_update_resume_unit
	ensure_service_shutdown_behavior
	stop_upload_server
	stop_service

	[[ "${1:-}" != "--resume" ]] || wait_for_repository
	deploy_from_git

	ensure_security_dependencies
	ensure_disk_health_tool
	ensure_zip_tool
	ensure_acl_tool
	ensure_heic_tool
	ensure_machines_tools
	skip_unused_network_wait
	install_go
	install_dependencies_if_needed
	run_database_migrations
	build_app
	build_upload_server
	start_service
	configure_reverse_proxy
	restart_dbus_helper_service
	restart_upload_server_service

	print_status "Running health check..."
	if ! healthcheck; then
		print_error "Health check failed at ${HOMEIO_HEALTHCHECK_URL}"; exit 1;
	fi

	ROLLBACK_READY="false"
	rm -f "${UPDATE_RESUME_FILE}"
	rm -rf "${PREVIOUS_DIR}"
	mark_system_version
	print_summary
}

main "$@"
