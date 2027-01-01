#!/usr/bin/env bash
# Restores a backup made by backup.sh (database, uploaded files and configuration).
# This replaces the current database content and uploaded files, and puts the backed-up
# configuration back in /etc/flock/flock.env. The Flock service is stopped while restoring and
# started again afterwards.
#
#   sudo /opt/flock/restore.sh /var/backups/flock/flock-backup-20261227-033000.tar.gz
#   sudo /opt/flock/restore.sh --latest            # newest backup in the backup folder
#   sudo /opt/flock/restore.sh --latest --yes      # don't ask for confirmation
#
# Options:
#   --latest      use the newest backup in --dir
#   --dir DIR     backup folder for --latest (default: /var/backups/flock)
#   --yes         don't ask for confirmation
#   -h, --help    show this help
#
# Database and upload locations are read from /etc/flock/flock.env (override the file with
# FLOCK_ENV_FILE). That file is then replaced by the copy inside the backup, except for the database,
# upload folder, port and host, which stay as they are on this machine.
set -euo pipefail

ENV_FILE="${FLOCK_ENV_FILE:-/etc/flock/flock.env}"
DIR=/var/backups/flock
SERVICE=flock
LATEST=0
ASSUME_YES=0
FILE=""
TMP=""
RESTART_ON_EXIT=0

info() { printf '\033[1;33m==>\033[0m %s\n' "$*"; }
ok() { printf '\033[1;32m✔\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m! %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m✖ %s\033[0m\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --latest) LATEST=1; shift ;;
    --dir) [ $# -ge 2 ] || die "--dir needs a folder"; DIR="$2"; shift 2 ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    -h|--help) sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]:-$0}" | sed '$d'; exit 0 ;;
    -*) die "Unknown option: $1 (see --help)" ;;
    *) [ -z "$FILE" ] || die "Give one backup file."; FILE="$1"; shift ;;
  esac
done

[ "$(id -u)" -eq 0 ] || die "Run as root (sudo)."
[ -f "$ENV_FILE" ] || die "Configuration not found: $ENV_FILE"
command -v psql >/dev/null || die "psql not found. Install the PostgreSQL client tools (for example: apt install postgresql-client)."

unquote() { local v="$1"; v="${v#\"}"; v="${v%\"}"; v="${v#\'}"; v="${v%\'}"; printf '%s' "$v"; }
env_get() {
  local v
  v="$({ grep -E "^$1=" "$ENV_FILE" 2>/dev/null || true; } | tail -1 | cut -d= -f2-)"
  unquote "$v"
}

DB_URL="$(env_get DATABASE_URL)"
[ -n "$DB_URL" ] || die "DATABASE_URL is not set in $ENV_FILE"
# The password goes through the environment: on the command line every user of this machine could read it.
if [[ "$DB_URL" =~ ^([a-z]+://[^:/@]+):([^@/]*)@(.*)$ ]]; then
  pw="${BASH_REMATCH[2]//\\/\\\\}"
  DB_URL="${BASH_REMATCH[1]}@${BASH_REMATCH[3]}"
  printf -v PGPASSWORD '%b' "${pw//%/\\x}"
  export PGPASSWORD
fi
UPLOAD_DIR="$(env_get UPLOAD_DIR)"
[ -n "$UPLOAD_DIR" ] || UPLOAD_DIR=/var/lib/flock/uploads

if [ "$LATEST" = 1 ]; then
  FILE="$(find "$DIR" -maxdepth 1 -type f -name 'flock-backup-*.tar.gz' 2>/dev/null | sort -r | head -1 || true)"
  [ -n "$FILE" ] || die "No backup found in $DIR"
elif [ -z "$FILE" ]; then
  die "Give a backup file, or --latest. See --help."
fi
[ -f "$FILE" ] || die "Backup not found: $FILE"

umask 077
# On the same disk as the uploads: /tmp is often too small for them, and moving them is instant.
mkdir -p "$(dirname "$UPLOAD_DIR")"
TMP="$(mktemp -d "$(dirname "$UPLOAD_DIR")/.flock-restore-XXXXXX")"
cleanup() {
  local rc=$?
  rm -rf "$TMP"
  # Bring the server back up if the restore failed after stopping it.
  if [ "$rc" -ne 0 ] && [ "$RESTART_ON_EXIT" = 1 ]; then systemctl start "$SERVICE" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

info "Reading $FILE"
tar -xzf "$FILE" -C "$TMP"
[ -s "$TMP/db.sql" ] || die "This is not a Flock backup (db.sql is missing)."
# Never drop or re-comment extensions: a managed database may have pg_trgm owned by another role,
# and then those statements fail. DROP OWNED below removes Flock's objects; CREATE EXTENSION
# IF NOT EXISTS in the dump installs a missing extension.
sed -E '/^(DROP|COMMENT ON) EXTENSION /d' "$TMP/db.sql" > "$TMP/db.restore.sql"

HAS_SYSTEMD=0
if command -v systemctl >/dev/null && [ -d /run/systemd/system ]; then HAS_SYSTEMD=1; fi
WAS_ACTIVE=0
if [ "$HAS_SYSTEMD" = 1 ] && systemctl is-active --quiet "$SERVICE" 2>/dev/null; then WAS_ACTIVE=1; fi

if [ "$ASSUME_YES" = 0 ]; then
  if ! { : </dev/tty; } 2>/dev/null; then die "Not a terminal; pass --yes to restore without confirmation."; fi
  {
    echo
    echo "   Backup:   $FILE"
    echo "   Database: $(printf '%s' "$DB_URL" | sed -E 's#(://[^:/@]+):[^@]*@#\1:***@#')"
    if [ -d "$TMP/uploads" ]; then echo "   Uploads:  $UPLOAD_DIR (replaced)"
    else echo "   Uploads:  none in this backup (left as they are)"; fi
    if [ -f "$TMP/flock.env" ]; then echo "   Config:   $ENV_FILE (replaced)"
    else echo "   Config:   none in this backup (left as it is)"; fi
    echo
    echo "   This replaces all current accounts, messages and files. There is no undo."
    printf '   Type "yes" to restore: '
  } >/dev/tty
  ans=""
  IFS= read -r ans </dev/tty || ans=""
  [ "$ans" = yes ] || die "Nothing was changed."
fi

if [ "$WAS_ACTIVE" = 1 ]; then
  info "Stopping Flock"
  systemctl stop "$SERVICE"
  RESTART_ON_EXIT=1
fi

info "Restoring the database"
# Drop everything the database user owns, then load the dump; both in one transaction, so a failure
# leaves the old database intact. An extension owned by another role stays in place.
psql "$DB_URL" -v ON_ERROR_STOP=1 --single-transaction -q -o "$TMP/psql.out" \
  -c "SET client_min_messages = warning" \
  -c "DROP OWNED BY CURRENT_USER CASCADE" \
  -f "$TMP/db.restore.sql"

if [ -d "$TMP/uploads" ]; then
  info "Restoring uploaded files"
  if [ -e "$UPLOAD_DIR" ]; then
    OLD="${UPLOAD_DIR%/}.before-restore-$(date +%Y%m%d-%H%M%S)"
    mv "$UPLOAD_DIR" "$OLD"
    warn "The previous upload folder was moved to $OLD"
  fi
  mv "$TMP/uploads" "$UPLOAD_DIR"
  if id flock >/dev/null 2>&1; then chown -R flock:flock "$UPLOAD_DIR"; fi
else
  warn "This backup has no uploaded files; the current upload folder was not changed."
fi

if [ -f "$TMP/flock.env" ]; then
  info "Restoring $ENV_FILE"
  if [ -f "$ENV_FILE" ]; then
    OLD_ENV="$ENV_FILE.before-restore-$(date +%Y%m%d-%H%M%S)"
    cp -p "$ENV_FILE" "$OLD_ENV"
    warn "The previous configuration was saved as $OLD_ENV"
  fi
  # What belongs to this machine stays: a backup from another server has that one's database password.
  HERE='^(DATABASE_URL|UPLOAD_DIR|PORT|HOST)='
  { grep -Ev "$HERE" "$TMP/flock.env" || true; echo; grep -E "$HERE" "$ENV_FILE" || true; } > "$ENV_FILE.new"
  chmod 640 "$ENV_FILE.new"
  if id flock >/dev/null 2>&1; then chown root:flock "$ENV_FILE.new"; fi
  mv -f "$ENV_FILE.new" "$ENV_FILE"
else
  warn "This backup has no configuration file; $ENV_FILE was not changed."
fi

if [ "$WAS_ACTIVE" = 1 ]; then
  info "Starting Flock"
  RESTART_ON_EXIT=0
  systemctl start "$SERVICE" || die "Flock didn't start. Check: journalctl -u $SERVICE -n 50"
  ok "Flock is running"
elif [ "$HAS_SYSTEMD" = 1 ]; then
  warn "Flock was not running before the restore; start it with: sudo systemctl start $SERVICE"
fi

ok "Restore finished from $FILE"
