#!/usr/bin/env bash
# Backs up the Flock database, uploaded files and configuration into one compressed archive:
#   flock-backup-YYYYMMDD-HHMMSS.tar.gz  (db.sql + uploads/ + flock.env)
#
# Run as root on the server:
#   sudo /opt/flock/backup.sh
#   sudo /opt/flock/backup.sh --keep 14
#   sudo /opt/flock/backup.sh --dir /mnt/backups --keep 30
#
# Options:
#   --dir DIR     where backups are written (default: /var/backups/flock; env BACKUP_DIR)
#   --keep N      how many backups to keep, newest first (default: 7; env BACKUP_KEEP)
#   -h, --help    show this help
#
# Reads DATABASE_URL and UPLOAD_DIR from /etc/flock/flock.env (override the file with
# FLOCK_ENV_FILE). A backup contains every message, file and secret: keep it private.
set -euo pipefail

ENV_FILE="${FLOCK_ENV_FILE:-/etc/flock/flock.env}"
DIR="${BACKUP_DIR:-/var/backups/flock}"
KEEP="${BACKUP_KEEP:-7}"
STAGE=""
TMP=""

info() { printf '\033[1;33m==>\033[0m %s\n' "$*"; }
ok() { printf '\033[1;32m✔\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m! %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m✖ %s\033[0m\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) [ $# -ge 2 ] || die "--dir needs a folder"; DIR="$2"; shift 2 ;;
    --keep) [ $# -ge 2 ] || die "--keep needs a number"; KEEP="$2"; shift 2 ;;
    -h|--help) sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]:-$0}" | sed '$d'; exit 0 ;;
    *) die "Unknown option: $1 (see --help)" ;;
  esac
done
[[ "$KEEP" =~ ^[0-9]+$ ]] && [ "$KEEP" -ge 1 ] || die "--keep must be a number from 1 up"

[ "$(id -u)" -eq 0 ] || die "Run as root (sudo)."
[ -f "$ENV_FILE" ] || die "Configuration not found: $ENV_FILE"
command -v pg_dump >/dev/null || die "pg_dump not found. Install the PostgreSQL client tools (for example: apt install postgresql-client)."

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

umask 077
mkdir -p "$DIR"
# Beside the backups, not in /tmp: that is often small, or in memory.
STAGE="$(mktemp -d "$DIR/.flock-stage-XXXXXX")"
TMP="$DIR/.flock-backup-$$.tmp"
cleanup() { rm -rf "$STAGE" "$TMP"; }
trap cleanup EXIT

info "Dumping the database"
# No --clean: restore drops the old tables itself. With --clean, pg_dump puts DROP EXTENSION in
# the dump, which fails when pg_trgm is owned by another role (for example on a managed database).
pg_dump "$DB_URL" --no-owner --no-privileges -f "$STAGE/db.sql"
[ -s "$STAGE/db.sql" ] || die "pg_dump produced an empty dump."
cp "$ENV_FILE" "$STAGE/flock.env"
chmod 600 "$STAGE/flock.env"

TAR_FILES=(db.sql flock.env)
if [ -d "$UPLOAD_DIR" ]; then
  # Store the folder as "uploads/" whatever its real path is.
  ln -s "$UPLOAD_DIR" "$STAGE/uploads"
  TAR_FILES+=(uploads)
else
  warn "Upload folder not found ($UPLOAD_DIR); the backup has the database and configuration only."
fi

OUT="$DIR/flock-backup-$(date +%Y%m%d-%H%M%S).tar.gz"
info "Writing $OUT"
# 1 = a file changed or went away while it was read: people send and delete files during a backup.
rc=0
tar -czhf "$TMP" -C "$STAGE" "${TAR_FILES[@]}" || rc=$?
[ "$rc" -le 1 ] || die "Could not write the backup (tar: $rc). Is the disk full?"
mv -f "$TMP" "$OUT"

# Keep only the newest KEEP archives.
mapfile -t OLD < <(find "$DIR" -maxdepth 1 -type f -name 'flock-backup-*.tar.gz' | sort -r | tail -n +"$((KEEP + 1))")
if [ "${#OLD[@]}" -gt 0 ]; then rm -f "${OLD[@]}"; fi

ok "Backup saved: $OUT ($(du -h "$OUT" | cut -f1))"
