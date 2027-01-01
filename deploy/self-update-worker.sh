#!/usr/bin/env bash
# Downloads the requested Flock release package from GitHub and installs it with the bundled
# installer. Runs as root from flock-self-update.service, which systemd starts when the Flock server
# (running unprivileged, hardened with NoNewPrivileges) drops a request file:
#   /var/lib/flock/self-update-request   -> one line: the release tag, e.g. v1.10.2
# The file is the only thing the service user controls; the tag is validated here again.
#
# Trust: the repository is never taken from the request. It comes from the root-owned server
# configuration (/etc/flock/flock.env, FLOCK_REPO) or the main repository, and the requested tag
# (reached through the GitHub mirror of /etc/flock/mirrors.conf when the owner set one: flockctl mirrors)
# must be the latest GitHub release of that repository. Self-update must also be switched on there
# with SELF_UPDATE_ENABLED=1. The package's sha256 sidecar is checked before anything is installed.
# Keeps /etc/flock/flock.env and the database.
set -euo pipefail

REQUEST=/var/lib/flock/self-update-request
ENV_FILE=/etc/flock/flock.env
LOG=/var/log/flock-self-update.log
exec >>"$LOG" 2>&1

env_value() { grep -E "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d "\"' " || true; }

[ -f "$REQUEST" ] && [ ! -L "$REQUEST" ] || { echo "[$(date -Is)] no update request"; rm -f "$REQUEST"; exit 0; }
TAG="$(head -c 200 "$REQUEST" | sed -n 1p | tr -d '[:space:]')"
rm -f "$REQUEST" # consume first: a failed update must not retrigger in a loop

# Never log what was refused: the log is readable by everyone on the server.
[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "[$(date -Is)] invalid release tag refused"; exit 2; }
echo "[$(date -Is)] self-update to $TAG requested"

# Self-update is off unless the server owner enabled it in the root-owned configuration.
[ "$(env_value SELF_UPDATE_ENABLED)" = "1" ] || { echo "Self-update is disabled (set SELF_UPDATE_ENABLED=1 in $ENV_FILE)"; exit 0; }

# Never go backwards or reinstall the same release.
CURRENT="$(head -1 /opt/flock/VERSION 2>/dev/null | grep -oE '[0-9]+(\.[0-9]+)*' | head -1 || true)"
if [ -n "$CURRENT" ] && [ "$(printf '%s\n%s\n' "${TAG#v}" "$CURRENT" | sort -V | tail -1)" != "${TAG#v}" -o "${TAG#v}" = "$CURRENT" ]; then
  echo "Release $TAG is not newer than the installed $CURRENT; nothing to do"
  exit 0
fi

# The trusted repository: the root-owned configuration or the built-in default (never the request).
REPO="$(env_value FLOCK_REPO)"
[[ "$REPO" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || REPO=Pourii83/Flock

# The owner's GitHub mirror (root-owned file, a prefix for github.com links), used after a direct try.
MIRROR="$(grep -E '^GITHUB_MIRROR=https?://' /etc/flock/mirrors.conf 2>/dev/null | tail -1 | cut -d= -f2- || true)"
get() { # get URL [curl options]
  local url="$1"; shift
  curl -fsSL --retry 2 --connect-timeout 15 "$@" "$url" && return 0
  [ -n "$MIRROR" ] && curl -fsSL --retry 2 --connect-timeout 15 "$@" "${MIRROR%/}/$url"
}

# The tag must be the latest release of that repository, so a stale or made-up request can't
# install anything else.
LATEST_JSON="$(get "https://api.github.com/repos/$REPO/releases/latest" -H 'Accept: application/vnd.github+json' || true)"
LATEST_TAG="$(printf '%s' "$LATEST_JSON" | grep -m1 -oE '"tag_name"[[:space:]]*:[[:space:]]*"[^"]+"' | sed -E 's/.*"([^"]+)"$/\1/' || true)"
if [ -z "$LATEST_TAG" ] || [ "$LATEST_TAG" != "$TAG" ]; then
  echo "Release $TAG is not the latest release of $REPO (latest: ${LATEST_TAG:-unknown}); refusing to install"
  exit 1
fi
echo "[$(date -Is)] $TAG is the latest release of $REPO"

BASE="https://github.com/$REPO/releases/download/$TAG"
# The package built for this machine (releases ship x64 and arm64).
case "$(uname -m)" in
  x86_64 | amd64) ARCH=x64 ;;
  aarch64 | arm64) ARCH=arm64 ;;
  *) echo "Unsupported CPU architecture: $(uname -m)"; exit 2 ;;
esac
ASSET=flock-server-linux-$ARCH.tar.gz
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

for attempt in 1 2 3; do
  if get "$BASE/$ASSET" -o "$TMP/$ASSET"; then break; fi
  echo "[$(date -Is)] download attempt $attempt failed"
  sleep 5
done
[ -s "$TMP/$ASSET" ] || { echo "download failed"; exit 1; }

# The release must publish a sha256 sidecar; without a verified checksum nothing is installed.
get "$BASE/$ASSET.sha256" -o "$TMP/$ASSET.sha256" \
  || { echo "no sha256 sidecar for $TAG: refusing to install"; exit 1; }
(cd "$TMP" && sha256sum -c "$ASSET.sha256") || { echo "checksum mismatch: refusing to install"; exit 1; }

tar -xzf "$TMP/$ASSET" -C "$TMP"
chmod +x "$TMP/flock-server/install.sh" "$TMP/flock-server/uninstall.sh"
bash "$TMP/flock-server/install.sh" --yes
echo "[$(date -Is)] self-update to $TAG finished; VERSION: $(head -1 /opt/flock/VERSION 2>/dev/null || echo unknown)"
