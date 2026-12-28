#!/usr/bin/env bash
set -Eeuo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
NC='\033[0m'

SCRIPT_NAME="install.sh"

APP_NAME="home-server"
INSTALL_DIR="${HOMEIO_INSTALL_DIR:-/opt/home-server}"
ENV_FILE="${INSTALL_DIR}/.env"
SERVICE_NAME="${HOMEIO_SERVICE_NAME:-home-server}"
DBUS_SERVICE_NAME="${HOMEIO_DBUS_SERVICE_NAME:-home-server-dbus}"
APP_PORT="${HOMEIO_APP_PORT:-${HOMEIO_PORT:-12026}}"
PUBLIC_PORT="${HOMEIO_PUBLIC_PORT:-80}"
NGINX_SITE_NAME="${HOMEIO_NGINX_SITE_NAME:-home-server}"
REPO_URL="${HOMEIO_REPO_URL:-https://github.com/doctor-io/homeio.git}"
REPO_BRANCH="${HOMEIO_REPO_BRANCH:-main}"

# The tarball install path is gone; a pinned version is now a git tag.
if [[ -n "${HOMEIO_RELEASE_TAG:-}" || -n "${HOMEIO_RELEASE_TARBALL_URL:-}" ]]; then
	echo "[!] HOMEIO_RELEASE_TAG and HOMEIO_RELEASE_TARBALL_URL are no longer supported." >&2
	echo "[!] Homeio installs with git. To pin a version, set HOMEIO_REPO_BRANCH to its tag, for example HOMEIO_REPO_BRANCH=v1.10.0." >&2
	exit 1
fi

NODE_VERSION="${NODE_VERSION:-22.14.0}"
GO_VERSION="${GO_VERSION:-1.23.4}"
YQ_VERSION="${YQ_VERSION:-4.45.4}"
DOCKER_VERSION="${DOCKER_VERSION:-}"   # empty = always install latest
DOCKER_INSTALL_SCRIPT_COMMIT="${DOCKER_INSTALL_SCRIPT_COMMIT:-master}"

UPLOAD_SERVICE_NAME="${HOMEIO_UPLOAD_SERVICE_NAME:-home-server-upload}"
HOMEIO_INSTALL_YQ="${HOMEIO_INSTALL_YQ:-false}"
HOMEIO_HOSTNAME="${HOMEIO_HOSTNAME:-}"
HOMEIO_ALLOW_OTHER_NODE="${HOMEIO_ALLOW_OTHER_NODE:-false}"
HOMEIO_VERBOSE="${HOMEIO_VERBOSE:-false}"
HOMEIO_DRY_RUN="${HOMEIO_DRY_RUN:-false}"

EFFECTIVE_DB_USER=""

print_status() { echo -e "${GREEN}[+]${NC} $1"; }
print_error() { echo -e "${RED}[!]${NC} $1" >&2; }
print_warn() { echo -e "${YELLOW}[*]${NC} $1"; }
print_dry() { echo -e "${BLUE}[DRY]${NC} Would: $1"; }

run_step() {
	local label="${1}"
	shift
	if [[ "${HOMEIO_DRY_RUN}" == "true" ]]; then
		print_dry "${label}"
		return 0
	fi
	print_status "${label}"
	"$@"
}

command_exists() {
	command -v "$1" >/dev/null 2>&1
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

# Without HOMEIO_REPO_BRANCH, install the latest published release rather than
# whatever main holds between a merge and its release. git fetches a tag the
# same way as a branch.
resolve_repo_ref() {
	[[ -n "${HOMEIO_REPO_BRANCH:-}" ]] && return 0
	local tag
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

run_cmd() {
	local cmd="${1}"
	bash -c "${cmd}"
}

validate_identifiers() {
	local db_user="${HOMEIO_DB_USER:-home_server}"
	local db_name="${HOMEIO_DB_NAME:-home_server}"
	local admin_username="${HOMEIO_ADMIN_USERNAME:-auto}"

	[[ "${db_user}" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || { print_error "Invalid HOMEIO_DB_USER: ${db_user}"; exit 1; }
	[[ "${db_name}" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || { print_error "Invalid HOMEIO_DB_NAME: ${db_name}"; exit 1; }
	[[ "${HOMEIO_VERBOSE}" == "true" || "${HOMEIO_VERBOSE}" == "false" ]] || { print_error "Invalid HOMEIO_VERBOSE: ${HOMEIO_VERBOSE} (expected true|false)"; exit 1; }
	[[ "${HOMEIO_DRY_RUN}" == "true" || "${HOMEIO_DRY_RUN}" == "false" ]] || { print_error "Invalid HOMEIO_DRY_RUN: ${HOMEIO_DRY_RUN} (expected true|false)"; exit 1; }
	if [[ "${admin_username}" != "auto" ]]; then
		[[ "${admin_username}" =~ ^[a-zA-Z0-9._-]{3,64}$ ]] || { print_error "Invalid HOMEIO_ADMIN_USERNAME: ${admin_username}"; exit 1; }
	fi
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

ensure_apt() {
	command_exists apt-get || { print_error "This installer supports Debian/Ubuntu/Raspberry Pi OS only (apt-get required)."; exit 1; }
}

normalize_hostname() {
	local input="${1:-}"
	# Remove whitespace and lowercase
	input="$(echo "${input}" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
	# Strip .local if provided
	if [[ "${input}" == *.local ]]; then
		input="${input%.local}"
	fi
	# Default if empty
	if [[ -z "${input}" ]]; then
		input="homeio"
	fi
	# Basic validation (allow dots for FQDN)
	if ! [[ "${input}" =~ ^[a-z0-9][a-z0-9.-]{0,62}$ ]]; then
		print_error "Invalid hostname: ${input}. Use letters, numbers, hyphens, and dots."
		exit 1
	fi
	echo "${input}"
}

configure_hostname() {
	local desired="${HOMEIO_HOSTNAME}"

	if [[ -z "${desired}" && -t 0 ]]; then
		echo "Enter the hostname for Home Server (used as <hostname>.local)."
		read -r -p "Hostname [homeio]: " desired
	fi

	desired="$(normalize_hostname "${desired}")"

	if command_exists hostnamectl; then
		hostnamectl set-hostname "${desired}"
	else
		echo "${desired}" >/etc/hostname
		hostname "${desired}"
	fi

	local hosts_entry="127.0.1.1 ${desired}"
	if [[ "${desired}" != *.* ]]; then
		hosts_entry="${hosts_entry} ${desired}.local"
	fi

	if grep -qE '^127\.0\.1\.1' /etc/hosts; then
		sed -i "s|^127\.0\.1\.1.*|${hosts_entry}|" /etc/hosts
	else
		echo "${hosts_entry}" >>/etc/hosts
	fi

	if [[ "${desired}" == *.* ]]; then
		print_status "Hostname set to ${desired}. Configure DNS to point this name to the server."
	else
		print_status "Hostname set to ${desired}. Access via http://${desired}.local"
	fi
}

# Install postgresql-common on its own, before the postgresql metapackage.
# apt preconfigures every package in a batch before unpacking any of them, and
# the postgresql metapackage's debconf script calls pg_lsclusters — which ships
# in postgresql-common. In a single batch it isn't unpacked yet, so the install
# prints "pg_lsclusters: not found". Harmless, but it reads like a failure.
install_postgresql_common() {
	if [[ "${HOMEIO_VERBOSE}" == "true" ]]; then
		apt-get install -y postgresql-common
	else
		apt-get install -y -qq postgresql-common >/dev/null
	fi
}

install_packages() {
	print_status "Installing system dependencies..."
	if [[ "${HOMEIO_VERBOSE}" == "true" ]]; then
		apt-get update -y
		install_postgresql_common
		apt-get install -y \
			ca-certificates \
			curl \
			gnupg \
			git \
			jq \
			rsync \
			python3 \
			build-essential \
			libudev-dev \
			tar \
			xz-utils \
			zip \
			unzip \
			procps \
			postgresql \
			postgresql-contrib \
			openssl
	else
		apt-get update -qq >/dev/null
		install_postgresql_common
		apt-get install -y -qq \
			ca-certificates \
			curl \
			gnupg \
			git \
			jq \
			rsync \
			python3 \
			build-essential \
			libudev-dev \
			tar \
			xz-utils \
			zip \
			unzip \
			procps \
			postgresql \
			postgresql-contrib \
			openssl >/dev/null
	fi
}

install_extras() {

	print_status "Installing full extras..."
	if [[ "${HOMEIO_VERBOSE}" == "true" ]]; then
		apt-get install -y \
			network-manager \
			nginx \
			systemd-timesyncd \
			openssh-server \
			avahi-daemon \
			avahi-discover \
			avahi-utils \
			libnss-mdns \
			bluez \
			sudo \
			nano \
			vim \
			less \
			man \
			iproute2 \
			iputils-ping \
			wget \
			usbutils \
			whois \
			fswatch \
			gettext-base \
			dmidecode \
			unar \
			imagemagick \
			ffmpeg \
			ufw \
			fail2ban \
			python3-systemd \
			samba \
			wsdd2 \
			cifs-utils \
			smbclient \
			acl \
			gdisk \
			parted \
			e2fsprogs \
			exfatprogs
	else
		apt-get install -y -qq \
			network-manager \
			nginx \
			systemd-timesyncd \
			openssh-server \
			avahi-daemon \
			avahi-discover \
			avahi-utils \
			libnss-mdns \
			bluez \
			sudo \
			nano \
			vim \
			less \
			man \
			iproute2 \
			iputils-ping \
			wget \
			usbutils \
			whois \
			fswatch \
			gettext-base \
			dmidecode \
			unar \
			imagemagick \
			ffmpeg \
			ufw \
			fail2ban \
			python3-systemd \
			samba \
			wsdd2 \
			cifs-utils \
			smbclient \
			acl \
			gdisk \
			parted \
			e2fsprogs \
			exfatprogs >/dev/null
	fi

	# ntfs-3g only on amd64
	if [[ "$(detect_arch)" == "x64" ]]; then
		if [[ "${HOMEIO_VERBOSE}" == "true" ]]; then
			apt-get install -y ntfs-3g
		else
			apt-get install -y -qq ntfs-3g >/dev/null
		fi
	fi

	# Let HomeIO manage these when needed
	systemctl disable smbd wsdd2 >/dev/null 2>&1 || true
	systemctl enable --now avahi-daemon >/dev/null 2>&1 || true
	configure_fail2ban_backend
	systemctl enable --now fail2ban >/dev/null 2>&1 || true
	systemctl restart fail2ban >/dev/null 2>&1 || true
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

deploy_os_configs() {
	print_status "Deploying OS configuration overlays..."

	local overlay_src="${INSTALL_DIR}/packages/os/overlay-common"

	if [[ ! -d "${overlay_src}" ]]; then
		print_status "No OS overlays found at ${overlay_src}, skipping."
		return
	fi

	# Deploy netplan config to use NetworkManager
	if [[ -f "${overlay_src}/etc/netplan/01-netcfg.yaml" ]]; then
		mkdir -p /etc/netplan
		cp "${overlay_src}/etc/netplan/01-netcfg.yaml" /etc/netplan/01-netcfg.yaml
		chmod 600 /etc/netplan/01-netcfg.yaml
		print_status "Deployed netplan config to use NetworkManager renderer"

		# Apply netplan configuration
		netplan apply >/dev/null 2>&1 || true
		sleep 2
		skip_unused_network_wait
	fi

	# Deploy NetworkManager config
	if [[ -f "${overlay_src}/etc/NetworkManager/NetworkManager.conf" ]]; then
		mkdir -p /etc/NetworkManager
		cp "${overlay_src}/etc/NetworkManager/NetworkManager.conf" /etc/NetworkManager/NetworkManager.conf
		# Restart NetworkManager to apply the new configuration
		systemctl restart NetworkManager >/dev/null 2>&1 || true
		sleep 2  # Give NetworkManager time to reinitialize devices
		print_status "Deployed NetworkManager.conf and restarted NetworkManager"
	fi

	# Deploy systemd logind configs
	if [[ -d "${overlay_src}/etc/systemd/logind.conf.d" ]]; then
		mkdir -p /etc/systemd/logind.conf.d
		cp "${overlay_src}/etc/systemd/logind.conf.d/"*.conf /etc/systemd/logind.conf.d/ 2>/dev/null || true
		systemctl restart systemd-logind >/dev/null 2>&1 || true
		print_status "Deployed logind configurations"
	fi

	# Deploy avahi-daemon config
	if [[ -f "${overlay_src}/etc/avahi/avahi-daemon.conf" ]]; then
		mkdir -p /etc/avahi
		cp "${overlay_src}/etc/avahi/avahi-daemon.conf" /etc/avahi/avahi-daemon.conf
		systemctl restart avahi-daemon >/dev/null 2>&1 || true
		print_status "Deployed avahi-daemon.conf"
	fi
}

install_docker() {

	if command_exists docker; then
		print_status "Docker already installed."
		return
	fi

	local version_args=()
	if [[ -n "${DOCKER_VERSION}" && "${DOCKER_VERSION}" != "latest" ]]; then
		print_status "Installing Docker ${DOCKER_VERSION}..."
		version_args=(--version "v${DOCKER_VERSION}")
	else
		print_status "Installing Docker (latest)..."
	fi

	if ! curl -fsSL "https://raw.githubusercontent.com/docker/docker-install/${DOCKER_INSTALL_SCRIPT_COMMIT}/install.sh" -o /tmp/install-docker.sh; then
		print_error "Failed to download Docker install script. Check your internet connection."
		exit 1
	fi

	local docker_log
	docker_log=$(mktemp)

	if [[ "${HOMEIO_VERBOSE}" == "true" ]]; then
		sh /tmp/install-docker.sh "${version_args[@]}" 2>&1 | tee "${docker_log}"
	else
		sh /tmp/install-docker.sh "${version_args[@]}" >"${docker_log}" 2>&1
	fi
	local docker_exit=$?
	rm -f /tmp/install-docker.sh

	if [[ ${docker_exit} -ne 0 ]]; then
		print_error "Docker installation failed (exit ${docker_exit})."
		print_error "Last output:"
		tail -20 "${docker_log}" >&2
		rm -f "${docker_log}"
		exit 1
	fi
	rm -f "${docker_log}"

	if ! systemctl enable --now docker >/dev/null 2>&1; then
		print_error "Docker installed but failed to start. Run: systemctl status docker"
		exit 1
	fi
}

install_node() {
	local arch
	arch="$(detect_arch)"

	if command_exists node; then
		local current
		current="$(node -v | sed 's/^v//')"
			if [[ "${current}" == "${NODE_VERSION}" ]]; then
			print_status "Node ${NODE_VERSION} already installed."
			return
		fi
		if [[ "${HOMEIO_ALLOW_OTHER_NODE}" == "true" ]]; then
			print_status "Using existing Node ${current} (HOMEIO_ALLOW_OTHER_NODE=true)."
			return
		fi
		print_status "Existing Node ${current} detected; installing Node ${NODE_VERSION}."
	fi

	local node_tar="node-v${NODE_VERSION}-linux-${arch}.tar.gz"
	local node_url="https://nodejs.org/dist/v${NODE_VERSION}/${node_tar}"
	local checksums_url="https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"
	local sha_expected=""

	print_status "Installing Node ${NODE_VERSION}..."
	curl -fsSL "${checksums_url}" -o /tmp/SHASUMS256.txt
	sha_expected="$(grep " ${node_tar}\$" /tmp/SHASUMS256.txt | awk '{print $1}')"
	[[ -n "${sha_expected}" ]] || { print_error "Could not find checksum for ${node_tar}"; exit 1; }

	curl -fsSL "${node_url}" -o "/tmp/${node_tar}"
	if [[ "${HOMEIO_VERBOSE}" == "true" ]]; then
		echo "${sha_expected}  /tmp/${node_tar}" | sha256sum -c -
	else
		echo "${sha_expected}  /tmp/${node_tar}" | sha256sum -c - >/dev/null
	fi
	tar -xzf "/tmp/${node_tar}" -C /usr/local --strip-components=1
	rm -f "/tmp/${node_tar}" /tmp/SHASUMS256.txt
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

install_upload_server_service() {
	command_exists systemctl || { print_error "systemd is required but systemctl is not available."; exit 1; }

	local unit_file="/etc/systemd/system/${UPLOAD_SERVICE_NAME}.service"
	print_status "Installing systemd unit ${UPLOAD_SERVICE_NAME}.service..."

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
	systemctl enable "${UPLOAD_SERVICE_NAME}.service"
	# `restart`, not `start` -- see the same note in install_systemd_service().
	systemctl restart "${UPLOAD_SERVICE_NAME}.service"

	sleep 1

	if systemctl is-active --quiet "${UPLOAD_SERVICE_NAME}"; then
		print_status "Upload server service started successfully!"
	else
		print_error "Upload server service failed to start. Check logs with: journalctl -u ${UPLOAD_SERVICE_NAME} -n 50"
		exit 1
	fi
}

install_yq() {
	if [[ "${HOMEIO_INSTALL_YQ}" != "true" ]]; then
		print_status "Skipping yq install (HOMEIO_INSTALL_YQ=${HOMEIO_INSTALL_YQ})."
		return
	fi

	if command_exists yq; then
		print_status "yq already installed."
		return
	fi

	local arch
	local yq_arch="arm64"
	local yq_sha=""
	arch="$(detect_arch)"
	if [[ "${arch}" == "x64" ]]; then
		yq_arch="amd64"
	fi

	print_status "Installing yq ${YQ_VERSION}..."
	curl -fsSL "https://github.com/mikefarah/yq/releases/download/v${YQ_VERSION}/checksums" -o /tmp/yq-checksums.txt
	yq_sha="$(grep " yq_linux_${yq_arch}\$" /tmp/yq-checksums.txt | awk '{print $1}')"
	[[ -n "${yq_sha}" ]] || { print_error "Could not find checksum for yq_linux_${yq_arch}"; exit 1; }

	curl -fsSL "https://github.com/mikefarah/yq/releases/download/v${YQ_VERSION}/yq_linux_${yq_arch}" -o /usr/local/bin/yq
	if [[ "${HOMEIO_VERBOSE}" == "true" ]]; then
		echo "${yq_sha}  /usr/local/bin/yq" | sha256sum -c -
	else
		echo "${yq_sha}  /usr/local/bin/yq" | sha256sum -c - >/dev/null
	fi
	chmod +x /usr/local/bin/yq
	rm -f /tmp/yq-checksums.txt
}

ensure_directories() {
	print_status "Ensuring installation directories..."

	mkdir -p "${INSTALL_DIR}"

	# App data directories
	print_status "Creating /DATA directories..."
	mkdir -p /DATA/{AppData,Documents,Media,Download,Pictures,Backups}
	chmod 755 /DATA

	# Stack storage (STORE_STACKS_ROOT) and logs
	mkdir -p /var/lib/home-server/stacks
	mkdir -p "${INSTALL_DIR}/logs"
}

clone_or_update_repo() {
	print_status "Syncing repository..."

	# Remove existing installation if present
	if [[ -d "${INSTALL_DIR}" ]]; then
		cd /tmp || cd /
		print_status "Removing existing installation..."
		rm -rf "${INSTALL_DIR}"
	fi

	resolve_repo_ref
	print_status "Cloning repository (${REPO_BRANCH})..."
	# Fail rather than prompt: this runs unattended from a curl pipe, and by
	# here the previous installation directory has already been removed, so a
	# wait on stdin is a wait with nothing left on disk. See update.sh for the
	# non-obvious case — a network that mangles git's protocol v2 makes git ask
	# for credentials to a public repository.
	GIT_TERMINAL_PROMPT=0 git clone --depth=1 --branch "${REPO_BRANCH}" "${REPO_URL}" "${INSTALL_DIR}" --quiet
}

unset_env_key() {
	local key="${1}"
	local file="${2}"
	local tmp_file
	tmp_file="$(mktemp)"

	awk -v key="${key}" '
		$0 ~ ("^" key "=") { next }
		{ print }
	' "${file}" >"${tmp_file}"

	cat "${tmp_file}" >"${file}"
	rm -f "${tmp_file}"
}

get_env_value() {
	local key="${1}"
	local file="${2}"
	[[ -f "${file}" ]] || return 1
	grep -E "^${key}=" "${file}" | head -n 1 | cut -d '=' -f 2-
}

set_env_key() {
	local key="${1}"
	local value="${2}"
	local file="${3}"
	local tmp_file
	tmp_file="$(mktemp)"

	awk -v key="${key}" -v value="${value}" '
		BEGIN { replaced = 0 }
		$0 ~ ("^" key "=") {
			if (!replaced) {
				print key "=" value
				replaced = 1
			}
			next
		}
		{ print }
		END {
			if (!replaced) {
				print key "=" value
			}
		}
	' "${file}" >"${tmp_file}"

	cat "${tmp_file}" >"${file}"
	rm -f "${tmp_file}"
}

create_env_file() {
	print_status "Creating .env file..."

	# Generate auth session secret if not provided
	local auth_session_secret="${HOMEIO_AUTH_SESSION_SECRET:-}"
	if [[ -z "${auth_session_secret}" ]]; then
		auth_session_secret="$(openssl rand -hex 32)"
		print_status "Generated AUTH_SESSION_SECRET"
	fi

	# Generate database password
	local db_password
	db_password="$(openssl rand -hex 24)"
	local db_user="${HOMEIO_DB_USER:-home_server}"
	local db_name="${HOMEIO_DB_NAME:-home_server}"
	local database_url="postgresql://${db_user}:${db_password}@127.0.0.1:5432/${db_name}"

	# Root only, from the first byte: it holds the session secret and the database password.
	install -m 600 /dev/null "${ENV_FILE}"
	cat > "${ENV_FILE}" <<EOF
# Home Server Configuration
# Generated on $(date)

# Server
PORT=${APP_PORT}
NODE_ENV=production
HOMEIO_HTTP_HOST=127.0.0.1

# Database
DATABASE_URL="${database_url}"
PG_MAX_CONNECTIONS=10

# Authentication
AUTH_SESSION_SECRET="${auth_session_secret}"
AUTH_COOKIE_SECURE=false

# System Metrics
METRICS_CACHE_TTL_MS=2000
METRICS_PUBLISH_INTERVAL_MS=2000
SSE_HEARTBEAT_MS=8000

# WebSocket
WEBSOCKET_ENABLED=true

# Logging
LOG_LEVEL=info
LOG_TO_FILE=true
LOG_FILE_PATH=${INSTALL_DIR}/logs/home-server.log
NEXT_PUBLIC_LOG_LEVEL=info

# D-Bus Helper
DBUS_HELPER_SOCKET_PATH=/run/home-server/dbus-helper.sock

# Docker/App Stacks
STORE_STACKS_ROOT=/var/lib/home-server/stacks
STORE_APP_DATA_ROOT=/DATA/AppData
EOF

	# The Terminal opens as the account that ran the installer through sudo, not
	# root (#103). Run straight as root, it stays root; Settings › Advanced changes it.
	# Same accounts as Settings lists: people's accounts, uid 1000 to 59999.
	local installer_user="${SUDO_USER:-}" installer_uid
	installer_uid="$(id -u "${installer_user:-root}" 2>/dev/null || echo 0)"
	if [[ -n "${installer_user}" && "${installer_uid}" -ge 1000 && "${installer_uid}" -lt 60000 ]]; then
		set_env_key "HOMEIO_TERMINAL_USER" "${installer_user}" "${ENV_FILE}"
		print_status "The Terminal will open as ${installer_user}"
	fi

	# Store for downstream steps
	EFFECTIVE_DB_USER="${db_user}"
	EFFECTIVE_DB_PASSWORD="${db_password}"
	EFFECTIVE_DB_NAME="${db_name}"

	print_status ".env file created successfully"
}

wait_for_postgres() {
	print_status "Waiting for PostgreSQL to be ready..."
	local attempts=0
	local max_attempts=20
	until runuser -u postgres -- psql -c "SELECT 1" >/dev/null 2>&1; do
		attempts=$((attempts + 1))
		if [[ "${attempts}" -ge "${max_attempts}" ]]; then
			print_error "PostgreSQL did not become ready after ${max_attempts} attempts"
			exit 1
		fi
		sleep 2
	done
	print_status "PostgreSQL is ready"
}

configure_local_postgres() {
	print_status "Configuring local PostgreSQL..."
	systemctl enable --now postgresql
	wait_for_postgres

	# psql above goes through the default cluster's socket, whatever its port.
	# The app connects over TCP, so point DATABASE_URL at that cluster's real
	# port: a cluster created next to an older one gets 5433, not 5432 (#82).
	local pg_port
	pg_port="$(runuser -u postgres -- psql -tAc 'SHOW port' | tr -d '[:space:]')"
	if [[ "${pg_port}" =~ ^[0-9]+$ ]] && [[ -f "${ENV_FILE}" ]]; then
		sed -i -E "s#^(DATABASE_URL=\"?postgresql://[^@]+@(127\.0\.0\.1|localhost)):[0-9]+/#\1:${pg_port}/#" "${ENV_FILE}"
		if [[ "${pg_port}" != "5432" ]]; then
			print_status "PostgreSQL listens on port ${pg_port}; DATABASE_URL updated"
		fi
	fi

	local db_user="${EFFECTIVE_DB_USER}"
	local db_pass="${EFFECTIVE_DB_PASSWORD}"
	local db_name="${EFFECTIVE_DB_NAME}"

	print_status "Ensuring PostgreSQL role '${db_user}'..."
	runuser -u postgres -- psql -v ON_ERROR_STOP=1 --set=db_user="${db_user}" --set=db_pass="${db_pass}" 2>&1 <<'SQL' || true
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L', :'db_user', :'db_pass')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'db_user')
\gexec

SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', :'db_user', :'db_pass')
WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'db_user')
\gexec
SQL

	print_status "Ensuring PostgreSQL database '${db_name}'..."
	if ! runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_database WHERE datname='${db_name}'" | grep -q 1; then
		runuser -u postgres -- createdb --owner="${db_user}" "${db_name}"
	fi
}

install_homeio() {
	print_status "Installing ${APP_NAME}..."

	if [[ ! -d "${INSTALL_DIR}" ]]; then
		print_error "Installation directory not found: ${INSTALL_DIR}"
		exit 1
	fi

	cd "${INSTALL_DIR}" || { print_error "Failed to enter installation directory"; exit 1; }

	local step_log
	step_log="$(mktemp)"

	# Install dependencies
	print_status "Installing npm dependencies (this may take a few minutes)..."
	if [[ "${HOMEIO_VERBOSE}" == "true" ]]; then
		npm ci || { print_error "npm ci failed"; exit 1; }
	else
		if ! npm ci --loglevel=error --no-audit --no-fund >"${step_log}" 2>&1; then
			print_error "npm ci failed."
			print_error "Last output:"
			tail -20 "${step_log}" >&2
			rm -f "${step_log}"
			exit 1
		fi
	fi

	# Initialize database schema
	print_status "Initializing database schema..."
	if [[ "${HOMEIO_VERBOSE}" == "true" ]]; then
		(set -a && source "${ENV_FILE}" && set +a && npm run db:init) || { print_error "Database initialization failed"; exit 1; }
	else
		if ! (set -a && source "${ENV_FILE}" && set +a && npm run db:init) >"${step_log}" 2>&1; then
			print_error "Database initialization failed."
			print_error "Last output:"
			tail -20 "${step_log}" >&2
			rm -f "${step_log}"
			exit 1
		fi
	fi

	# Build application
	# The tag lets it take the build published with the release (scripts/prebuilt.mjs).
	print_status "Preparing the application..."
	export HOMEIO_REPO_BRANCH="${REPO_BRANCH}"
	if [[ "${HOMEIO_VERBOSE}" == "true" ]]; then
		npm run build || { print_error "Build failed"; exit 1; }
	else
		if ! npm run build >"${step_log}" 2>&1; then
			print_error "Build failed."
			print_error "Last output:"
			tail -20 "${step_log}" >&2
			rm -f "${step_log}"
			exit 1
		fi
	fi

	rm -f "${step_log}"
	print_status "Installation completed successfully!"
}

install_systemd_service() {
	command_exists systemctl || { print_error "systemd is required but systemctl is not available."; exit 1; }

	local unit_file="/etc/systemd/system/${SERVICE_NAME}.service"
	print_status "Installing systemd unit ${SERVICE_NAME}.service..."

	cat >"${unit_file}" <<EOF
[Unit]
Description=${APP_NAME}
After=network-online.target postgresql.service docker.service
Wants=network-online.target postgresql.service

[Service]
Type=simple
User=root
WorkingDirectory=${INSTALL_DIR}
EnvironmentFile=${ENV_FILE}
Environment=UV_THREADPOOL_SIZE=64
ExecStart=/usr/bin/env node --import tsx ${INSTALL_DIR}/server.ts
Restart=always
RestartSec=10
KillMode=control-group
TimeoutStopSec=30s
StandardOutput=journal
StandardError=journal
SyslogIdentifier=${SERVICE_NAME}

[Install]
WantedBy=multi-user.target
EOF

	systemctl daemon-reload
	systemctl enable "${SERVICE_NAME}.service"
	# `restart`, not `start`: a re-run of this installer (e.g. re-syncing an
	# existing checkout) rebuilds the app on disk but `start` is a no-op on an
	# already-active unit, leaving the old process serving the new build's
	# static assets under a stale in-memory manifest.
	systemctl restart "${SERVICE_NAME}.service"

	# Wait a moment for service to start
	sleep 2

	# Check service status
	if systemctl is-active --quiet "${SERVICE_NAME}"; then
		print_status "${APP_NAME} service started successfully!"
	else
		print_error "${APP_NAME} service failed to start. Check logs with: journalctl -u ${SERVICE_NAME} -n 50"
		exit 1
	fi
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

install_reverse_proxy() {
	command_exists systemctl || { print_error "systemd is required but systemctl is not available."; exit 1; }
	command_exists nginx || { print_error "nginx is required but was not found."; exit 1; }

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
    client_body_timeout 3600s;
    client_header_timeout 3600s;
    client_body_buffer_size 128k;
    client_body_temp_path /var/lib/nginx/body;

    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    # error_page covers nginx's own 502 when Homeio is down. Upstream errors pass
    # through untouched, so an API's JSON reason (a 502 from the relay) reaches the page.

    error_page 502 503 504 /__homeio_unavailable.html;

    # Route file uploads directly to the Go upload server, bypassing Next.js.
    # The Go binary streams multipart data straight to disk with minimal overhead.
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
	systemctl restart nginx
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

# Read by Homeio at start: see SYSTEM_VERSION_FILE in update.sh.
# The same lock as update.sh: Homeio starts before this script is over, and its
# own `update.sh --system-only` must wait instead of changing the same units.
take_update_lock() {
	exec 9>"${HOMEIO_UPDATE_LOCK_FILE:-/run/lock/homeio-update.lock}"
	if ! flock -n 9; then
		print_error "Another Homeio install or update is already running. Wait for it to finish."
		exit 1
	fi
}

mark_system_version() {
	local file="${HOMEIO_SYSTEM_VERSION_FILE:-/var/lib/home-server/system-version}" version
	version="$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "${INSTALL_DIR}/package.json" | head -n 1)"
	[[ -n "${version}" ]] || return 0
	mkdir -p "$(dirname "${file}")"
	printf '%s\n' "${version}" >"${file}"
}

install_dbus_helper_service() {
	command_exists systemctl || { print_error "systemd is required but systemctl is not available."; exit 1; }

	local unit_file="/etc/systemd/system/${DBUS_SERVICE_NAME}.service"
	print_status "Installing systemd unit ${DBUS_SERVICE_NAME}.service..."

	cat >"${unit_file}" <<EOF
[Unit]
Description=${APP_NAME} DBus Network Helper
After=network.target dbus.service NetworkManager.service
Wants=NetworkManager.service

[Service]
Type=simple
User=root
Group=root
WorkingDirectory=${INSTALL_DIR}
Environment=DBUS_HELPER_SOCKET_PATH=/run/home-server/dbus-helper.sock
Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ExecStart=/usr/bin/env node ${INSTALL_DIR}/services/dbus-helper/index.mjs
Restart=on-failure
RestartSec=2
RuntimeDirectory=home-server
RuntimeDirectoryMode=0770
UMask=0007

[Install]
WantedBy=multi-user.target
EOF

	systemctl daemon-reload
	systemctl enable --now "${DBUS_SERVICE_NAME}.service"
	# `enable --now` only starts it if not already active -- restart so a
	# re-run of this installer actually picks up a changed dbus-helper build.
	systemctl restart "${DBUS_SERVICE_NAME}.service"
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

	auth_entry="/register"

	if [[ "${HOMEIO_DRY_RUN}" == "true" ]]; then
		print_status "Dry run complete. Above actions would be performed during actual installation."
		return
	fi

	echo ""
	echo -e "${GREEN}╭────────────────────────────────────────────────────╮${NC}"
	echo -e "${GREEN}│         Installation Complete!                    │${NC}"
	echo -e "${GREEN}├────────────────────────────────────────────────────┤${NC}"
	echo -e "${GREEN}│${NC}  ${APP_NAME} is now running and accessible via:    ${GREEN}│${NC}"
	echo -e "${GREEN}│${NC}                                                  ${GREEN}│${NC}"
	printf "%b\n" "${GREEN}│${NC}  ${BLUE}*${NC} Local:      ${BLUE}${local_url}${NC}"
	if [[ -n "${network_url}" ]]; then
		printf "%b\n" "${GREEN}│${NC}  ${BLUE}*${NC} Network:    ${BLUE}${network_url}${NC}"
	fi
	echo -e "${GREEN}│${NC}                                                  ${GREEN}│${NC}"
	echo -e "${GREEN}╰────────────────────────────────────────────────────╯${NC}"
	echo ""

	echo -e "${BLUE}Manage service:${NC}"
	echo -e "  sudo systemctl [start|stop|restart|status] ${SERVICE_NAME}.service"
	echo ""
	echo -e "${BLUE}Manage DBus helper:${NC}"
	echo -e "  sudo systemctl [start|stop|restart|status] ${DBUS_SERVICE_NAME}.service"
	echo ""
	echo -e "${BLUE}View logs:${NC}"
	echo -e "  sudo journalctl -u ${SERVICE_NAME}.service -f"
	echo -e "  sudo journalctl -u ${DBUS_SERVICE_NAME}.service -f"
	echo ""
	echo -e "${BLUE}Configuration:${NC}"
	echo -e "  Environment: ${ENV_FILE}"
	echo -e "  App runtime: 127.0.0.1:${APP_PORT}"
	echo -e "  Auth entry:  ${auth_entry}"
	echo ""
	echo -e "${YELLOW}⭐ Enjoying Homeio? Consider starring us on GitHub:${NC}"
	echo -e "  https://github.com/doctor-io/homeio"
	echo ""
}



redirect_to_update_if_installed() {
	# If an existing installation is detected, run update.sh instead to preserve data.
	# Set HOMEIO_FORCE_REINSTALL=true to skip this check and do a full reinstall.
	if [[ "${HOMEIO_FORCE_REINSTALL:-false}" == "true" ]]; then
		return
	fi

	local has_install_dir=false
	local has_service=false

	[[ -d "${INSTALL_DIR}" && -f "${INSTALL_DIR}/package.json" ]] && has_install_dir=true
	systemctl cat "${SERVICE_NAME}.service" >/dev/null 2>&1 && has_service=true

	if [[ "${has_install_dir}" == "false" && "${has_service}" == "false" ]]; then
		return
	fi

	echo ""
	print_warn "Existing HomeIO installation detected."
	print_warn "Running update.sh instead to preserve your data and configuration."
	print_warn "To force a full reinstall, set HOMEIO_FORCE_REINSTALL=true."
	echo ""

	resolve_repo_ref
	# Derive the raw.githubusercontent.com path from REPO_URL (which honors
	# HOMEIO_REPO_URL) instead of hardcoding the upstream repo -- otherwise
	# installing from a fork always redirects back to upstream's update.sh.
	local repo_path
	repo_path="$(echo "${REPO_URL}" | sed -E 's#^https://github\.com/##; s#\.git$##')"
	local update_url="https://raw.githubusercontent.com/${repo_path}/${REPO_BRANCH}/scripts/update.sh"
	local tmp_update
	tmp_update="$(mktemp /tmp/homeio-update-XXXXXX.sh)"

	if ! curl -fsSL "${update_url}" -o "${tmp_update}"; then
		print_error "Failed to download update script from ${update_url}"
		print_error "Run the update manually: curl -fsSL ${update_url} | sudo bash"
		rm -f "${tmp_update}"
		exit 1
	fi

	chmod +x "${tmp_update}"
	# Pass REPO_URL/REPO_BRANCH so update.sh stays on the same fork/branch as this installer.
	HOMEIO_REPO_URL="${REPO_URL}" HOMEIO_REPO_BRANCH="${REPO_BRANCH}" exec bash "${tmp_update}"
}

main() {
	run_step "Checking root privileges..." require_root
	redirect_to_update_if_installed
	run_step "Checking that nothing else is running..." take_update_lock
	run_step "Checking apt availability..." ensure_apt
	run_step "Validating installer configuration..." validate_identifiers
	run_step "Configuring hostname..." configure_hostname
	run_step "Installing base packages..." install_packages
	run_step "Installing extras packages..." install_extras
	run_step "Ensuring security dependencies..." ensure_security_dependencies
	run_step "Ensuring disk health tool..." ensure_disk_health_tool
	run_step "Ensuring HEIC photo decoder..." ensure_heic_tool
	run_step "Ensuring virtual machine tools..." ensure_machines_tools
	run_step "Installing Docker..." install_docker
	run_step "Installing Node.js..." install_node
	run_step "Installing Go..." install_go
	run_step "Installing yq (optional)..." install_yq
	run_step "Ensuring directories..." ensure_directories
	run_step "Syncing repository..." clone_or_update_repo
	run_step "Deploying OS configurations..." deploy_os_configs
	run_step "Creating environment file..." create_env_file
	run_step "Configuring PostgreSQL..." configure_local_postgres
	run_step "Installing application..." install_homeio
	run_step "Building upload server..." build_upload_server
	run_step "Installing app systemd service..." install_systemd_service
	run_step "Installing update resume unit..." install_update_resume_unit
	run_step "Installing upload server service..." install_upload_server_service
	run_step "Configuring reverse proxy..." install_reverse_proxy
	run_step "Installing DBus helper service..." install_dbus_helper_service
	mark_system_version
	print_summary
}

main "$@"
