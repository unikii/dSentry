#!/bin/sh
set -e

# dsnode one-line installer for Linux & macOS
#
# Usage (behind Caddy/Nginx, the API base is https://hub.example.com/api;
# when connecting directly to the hub API it is http://hub.example.com:9090):
#   curl -fsSL https://raw.githubusercontent.com/unikii/dsentry/main/scripts/install.sh | \
#     sudo GITHUB_REPO="unikii/dsentry" DSENTRY_PUSH_KEY="uuid_push_key" sh -s -- "https://hub.example.com/api"
#
# Legacy positional push key is also accepted:
#   sudo ./install.sh "https://hub.example.com/api" "uuid_push_key"
#
# Optional environment variables:
#   INSTALL_DIR=/opt/dSentry       Target install directory
#   DSNODE_VERSION=latest          Release tag (e.g. v1.2.3) or "latest"
#   INSTALL_SERVICE=1              Install & start/restart systemd/launchd service (0 to skip)
#   SKIP_SMARTCTL_CHECK=1          Skip local smartctl check
#
# Uninstall:
#   sudo ./install.sh --uninstall
#
# Safe to re-run for upgrades: the download is verified before it
# replaces the live binary, and dsnode.toml / dsnode.json are preserved.

GITHUB_REPO="${GITHUB_REPO:-unikii/dsentry}"
INSTALL_DIR="${INSTALL_DIR:-/opt/dSentry}"
DSNODE_VERSION="${DSNODE_VERSION:-latest}"
INSTALL_SERVICE="${INSTALL_SERVICE:-1}"

RED='\033[0;31m'
GREEN='\033[0;32m'
CYAN='\033[0;36m'
NC='\033[0m'

say() {
    printf '%b\n' "$*"
}

os_name="$(uname -s | tr '[:upper:]' '[:lower:]')"
case "$os_name" in
    linux)  os="linux" ;;
    darwin) os="darwin" ;;
    *)
        say "${RED}Unsupported OS: $os_name${NC}"
        exit 1
        ;;
esac

if [ "${1:-}" = "--uninstall" ]; then
    if [ "$(id -u)" -ne 0 ]; then
        say "${RED}Uninstall must be run as root (sudo).${NC}"
        exit 1
    fi
    if [ -z "$INSTALL_DIR" ] || [ "$INSTALL_DIR" = "/" ]; then
        say "${RED}Refusing to uninstall from unsafe INSTALL_DIR: '${INSTALL_DIR}'${NC}"
        exit 1
    fi
    say "${CYAN}Uninstalling dsnode...${NC}"
    if [ "$os" = "darwin" ]; then
        PLIST="/Library/LaunchDaemons/com.dsentry.dsnode.plist"
        if command -v launchctl >/dev/null 2>&1; then
            launchctl bootout system/com.dsentry.dsnode >/dev/null 2>&1 || true
        fi
        rm -f "$PLIST"
    else
        UNIT="/etc/systemd/system/dsnode.service"
        if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
            systemctl disable --now dsnode >/dev/null 2>&1 || true
            rm -f "$UNIT"
            systemctl daemon-reload >/dev/null 2>&1 || true
        else
            rm -f "$UNIT"
        fi
    fi
    rm -rf "${INSTALL_DIR}"
    say "${GREEN}dsnode uninstalled (${INSTALL_DIR} removed).${NC}"
    exit 0
fi

API_ENDPOINT="${1:-}"
PUSH_KEY="${2:-${DSENTRY_PUSH_KEY:-}}"

if [ -z "$API_ENDPOINT" ] || [ -z "$PUSH_KEY" ]; then
    say "${RED}Error: API endpoint and push key are required.${NC}"
    echo "Usage: DSENTRY_PUSH_KEY=\"uuid_push_key\" $0 \"https://hub.example.com/api\""
    echo "   or: $0 \"https://hub.example.com/api\" \"uuid_push_key\""
    echo "   or: $0 --uninstall"
    exit 1
fi

GITHUB_RELEASES="https://github.com/${GITHUB_REPO}/releases"
say "${GREEN}=== dsnode Installer ===${NC}"

arch_name="$(uname -m)"
case "$arch_name" in
    x86_64|amd64) arch="amd64" ;;
    aarch64|arm64) arch="arm64" ;;
    armv7l)
        if [ "$os" != "linux" ]; then
            say "${RED}Unsupported architecture for ${os}: $arch_name${NC}"
            exit 1
        fi
        arch="arm"
        say "${CYAN}32-bit ARMv7 detected, using arm binary${NC}"
        ;;
    *)
        say "${RED}Unsupported architecture: $arch_name${NC}"
        exit 1
        ;;
esac

binary="dsnode-${os}-${arch}"
if [ "$DSNODE_VERSION" = "latest" ]; then
    release_base="${GITHUB_RELEASES}/latest/download"
else
    release_base="${GITHUB_RELEASES}/download/${DSNODE_VERSION}"
fi
download_url="${release_base}/${binary}"
checksum_url="${release_base}/${binary}.sha256"

echo "Platform: ${os}/${arch}"
echo "Version: ${DSNODE_VERSION}"
echo "Install dir: ${INSTALL_DIR}"
echo "Downloading: ${download_url}"

if [ "$(id -u)" -ne 0 ]; then
    say "${RED}This installer must be run as root (sudo).${NC}"
    exit 1
fi

# Include Homebrew & sbin paths that sudo's secure_path often omits.
PATH_WITH_EXTRAS="${PATH}:/opt/homebrew/bin:/usr/local/bin:/usr/sbin:/sbin"
if ! PATH="$PATH_WITH_EXTRAS" command -v smartctl >/dev/null 2>&1 && [ "${SKIP_SMARTCTL_CHECK:-}" != "1" ]; then
    say "${RED}Error: 'smartctl' (smartmontools) not found on PATH.${NC}"
    echo "dsnode shells out to smartctl for every scan, so it cannot report anything without it."
    if [ "$os" = "darwin" ]; then
        echo "Install it with: brew install smartmontools"
    else
        echo "Install it with: sudo apt install smartmontools  (or the dnf/yum equivalent)"
    fi
    echo "Then re-run this installer, or bypass with: SKIP_SMARTCTL_CHECK=1"
    exit 1
fi

mkdir -p "${INSTALL_DIR}"

WAS_RUNNING=0
if command -v pgrep >/dev/null 2>&1 && pgrep -f "${INSTALL_DIR}/dsnode" >/dev/null 2>&1; then
    WAS_RUNNING=1
    say "${CYAN}Note: dsnode is currently running — replacing the binary atomically.${NC}"
fi

# Download to temp files first: writing straight onto a running binary
# fails on Linux (ETXTBSY), and a half-written download must never
# replace a working binary.
TMP_BIN="${INSTALL_DIR}/.dsnode.new.$$"
TMP_SUM="${INSTALL_DIR}/.dsnode.new.sha256.$$"
cleanup() {
    rm -f "$TMP_BIN" "$TMP_SUM"
}
trap cleanup EXIT INT TERM

if command -v curl >/dev/null 2>&1; then
    curl -fsSL "${download_url}" -o "$TMP_BIN"
    curl -fsSL "${checksum_url}" -o "$TMP_SUM"
elif command -v wget >/dev/null 2>&1; then
    wget -q "${download_url}" -O "$TMP_BIN"
    wget -q "${checksum_url}" -O "$TMP_SUM"
else
    say "${RED}Neither curl nor wget found. Install one of them and retry.${NC}"
    exit 1
fi

# The .sha256 file lists the release artifact name ("<hash>  dsnode-<os>-<arch>"),
# not our local filename, so compare hashes field-wise instead of `sha256sum -c`.
if command -v sha256sum >/dev/null 2>&1; then
    expected_hash=$(awk '{print $1; exit}' "$TMP_SUM" | tr 'A-Z' 'a-z')
    actual_hash=$(sha256sum "$TMP_BIN" | awk '{print $1}' | tr 'A-Z' 'a-z')
elif command -v shasum >/dev/null 2>&1; then
    expected_hash=$(awk '{print $1; exit}' "$TMP_SUM" | tr 'A-Z' 'a-z')
    actual_hash=$(shasum -a 256 "$TMP_BIN" | awk '{print $1}' | tr 'A-Z' 'a-z')
else
    say "${RED}Neither sha256sum nor shasum found. Cannot verify checksum.${NC}"
    exit 1
fi

if [ -z "$expected_hash" ] || [ "$expected_hash" != "$actual_hash" ]; then
    say "${RED}Checksum verification failed!${NC}"
    exit 1
fi

rm -f "$TMP_SUM"
chmod 0755 "$TMP_BIN"
mv -f "$TMP_BIN" "${INSTALL_DIR}/dsnode"
say "${GREEN}Binary installed and verified.${NC}"

echo ""
echo "Registering node with dSentry..."
# Pass the push key via environment variable so it does not appear in process args.
node_output=$(DSENTRY_PUSH_KEY="${PUSH_KEY}" "${INSTALL_DIR}/dsnode" \
    -register \
    -api-endpoint "${API_ENDPOINT}" 2>&1) || {
    say "${RED}Registration failed:${NC}"
    echo "$node_output"
    exit 1
}
echo "$node_output"

SERVICE_CONFIGURED=0
if [ "$INSTALL_SERVICE" = "1" ]; then
    if [ "$os" = "darwin" ] && command -v launchctl >/dev/null 2>&1; then
        PLIST="/Library/LaunchDaemons/com.dsentry.dsnode.plist"
        if [ ! -f "$PLIST" ]; then
            cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.dsentry.dsnode</string>
  <key>ProgramArguments</key><array><string>${INSTALL_DIR}/dsnode</string></array>
  <key>WorkingDirectory</key><string>${INSTALL_DIR}</string>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
</dict></plist>
EOF
            chown root:wheel "$PLIST"
            chmod 0644 "$PLIST"
        fi
        if launchctl print system/com.dsentry.dsnode >/dev/null 2>&1; then
            launchctl kickstart -k system/com.dsentry.dsnode
            say "${GREEN}launchd daemon restarted (system/com.dsentry.dsnode).${NC}"
        else
            launchctl bootstrap system "$PLIST"
            say "${GREEN}launchd daemon installed and started (system/com.dsentry.dsnode).${NC}"
        fi
        SERVICE_CONFIGURED=1
    elif [ "$os" = "linux" ] && command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
        UNIT="/etc/systemd/system/dsnode.service"
        if [ ! -f "$UNIT" ]; then
            cat >"$UNIT" <<EOF
[Unit]
Description=dsnode - Storage Health Monitor
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${INSTALL_DIR}
ExecStart=${INSTALL_DIR}/dsnode
Restart=on-failure
RestartSec=60
RestartPreventExitStatus=2

[Install]
WantedBy=multi-user.target
EOF
            chmod 0644 "$UNIT"
        fi
        systemctl daemon-reload
        systemctl enable dsnode >/dev/null 2>&1
        systemctl restart dsnode
        say "${GREEN}systemd service enabled and running (dsnode.service).${NC}"
        SERVICE_CONFIGURED=1
    fi
fi

echo ""
say "${GREEN}=== dsnode installed successfully ===${NC}"
echo ""
if [ "$SERVICE_CONFIGURED" = "1" ]; then
    if [ "$os" = "darwin" ]; then
        echo "Manage service:"
        echo "  sudo launchctl print system/com.dsentry.dsnode"
        echo "  sudo launchctl kickstart -k system/com.dsentry.dsnode"
    else
        echo "Manage service:"
        echo "  sudo systemctl status dsnode"
        echo "  sudo journalctl -u dsnode -f"
    fi
else
    echo "To run manually:"
    echo "  ${INSTALL_DIR}/dsnode"
    echo ""
    if [ "$os" = "darwin" ]; then
        if [ "$WAS_RUNNING" = "1" ] || [ -f /Library/LaunchDaemons/com.dsentry.dsnode.plist ]; then
            echo "dsnode was already installed — restart the launchd daemon to pick up the new binary:"
            echo "  sudo launchctl kickstart -k system/com.dsentry.dsnode"
            echo ""
        fi
        echo "To run as a launchd daemon at startup:"
        cat <<EOF
sudo tee /Library/LaunchDaemons/com.dsentry.dsnode.plist <<'PLIST_EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.dsentry.dsnode</string>
  <key>ProgramArguments</key><array><string>${INSTALL_DIR}/dsnode</string></array>
  <key>WorkingDirectory</key><string>${INSTALL_DIR}</string>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
</dict></plist>
PLIST_EOF
sudo launchctl bootstrap system /Library/LaunchDaemons/com.dsentry.dsnode.plist
EOF
    else
        if [ "$WAS_RUNNING" = "1" ] || [ -f /etc/systemd/system/dsnode.service ]; then
            echo "dsnode was already installed — restart the service to pick up the new binary:"
            echo "  sudo systemctl restart dsnode"
            echo ""
        fi
        echo "To install as a systemd service:"
        cat <<EOF
sudo tee /etc/systemd/system/dsnode.service <<'UNIT_EOF'
[Unit]
Description=dsnode - Storage Health Monitor
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${INSTALL_DIR}
ExecStart=${INSTALL_DIR}/dsnode
Restart=on-failure
RestartSec=60
RestartPreventExitStatus=2

[Install]
WantedBy=multi-user.target
UNIT_EOF
sudo systemctl daemon-reload
sudo systemctl enable --now dsnode
EOF
    fi
fi
