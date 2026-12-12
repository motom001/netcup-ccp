#!/bin/sh
# Start of the container. Same behaviour as Ablago's image (motom001/dms, #1354 and #1466), kept small:
#
# - Started as root (the default), it picks the user the panel runs as, takes over what root owns in the data folder,
#   and then starts the panel as that user with setpriv (numbers only, no entry in /etc/passwd, no_new_privs: the
#   panel can never become root again).
# - Which user: PUID/PGID if set; otherwise the owner of the mounted data folder (so a folder of a NAS user just
#   works); otherwise 1000:1000. Never root.
# - Data folder: DATA_DIR; if it is not set and /data is mounted, /data.
# - Started without root (docker run --user, compose "user:"), it changes nothing and starts the panel directly.
#
# If the panel still cannot write there, it does not crash: it starts ephemeral and the overview names the cause and
# the remedy (src/server/storage.ts).
set -eu
log() { echo "[netcup-ccp] $*"; }

if [ "$(id -u)" != 0 ]; then
  exec "$@"
fi

mounted() { awk -v p="$1" '$5 == p { f = 1 } END { exit !f }' /proc/self/mountinfo 2>/dev/null; }
fit() {
  case "$1:$2" in :* | *: | *[!0-9:]* | *:*:*) return 1 ;; esac
  [ "$1" != 0 ] && [ "$2" != 0 ]
}

if [ -z "${DATA_DIR:-}" ] && mounted /data; then
  DATA_DIR=/data
  export DATA_DIR
  log "/data is mounted: the panel keeps its data there (DATA_DIR=/data)."
fi
DATA=${DATA_DIR:-}

CHOSEN=0
if [ -n "${PUID:-}" ] || [ -n "${PGID:-}" ]; then
  U=${PUID:-1000}
  G=${PGID:-1000}
  CHOSEN=1
  WHY="from PUID/PGID"
else
  U=1000
  G=1000
  WHY="default"
  if [ -n "$DATA" ] && [ -d "$DATA" ]; then
    k=$(stat -c %u:%g "$DATA" 2>/dev/null || echo "")
    if fit "${k%%:*}" "${k#*:}"; then
      U=${k%%:*}
      G=${k#*:}
      WHY="like the owner of $DATA"
    fi
  fi
fi
if ! fit "$U" "$G"; then
  log "PUID and PGID must be numbers other than 0 (now $U:$G); using 1000:1000."
  U=1000
  G=1000
  WHY="default"
fi

if [ -n "$DATA" ]; then
  mkdir -p "$DATA" 2>/dev/null || true
  if [ -d "$DATA" ]; then
    # Take over as little as possible: what root owns (made by Docker or an older start); with PUID/PGID everything
    # that is not theirs. The folder holds only the panel's own files.
    if [ "$CHOSEN" = 1 ]; then
      n=$(find "$DATA" ! -user "$U" 2>/dev/null | wc -l)
      [ "$n" = 0 ] || find "$DATA" ! -user "$U" -exec chown -h "$U:$G" {} + 2>/dev/null || n=0
    else
      n=$(find "$DATA" -user 0 2>/dev/null | wc -l)
      [ "$n" = 0 ] || find "$DATA" -user 0 -exec chown -h "$U:$G" {} + 2>/dev/null || n=0
    fi
    n=$((n + 0))
    [ "$n" = 0 ] || log "Gave $n entries in $DATA to user $U, group $G."
  fi
fi

log "Running as user $U, group $G ($WHY)."
exec setpriv --reuid="$U" --regid="$G" --clear-groups --no-new-privs -- env HOME=/tmp "$@"
