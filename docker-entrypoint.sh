#!/bin/sh
set -eu

# Data volume declared in the Dockerfile: the only path whose ownership is
# ever changed. Files shipped in the image are never handed to the app user.
VOLUME_DIR=/app/data
HISTORY_PATH="${HISTORY_FILE:-data/history.json}"
case "$HISTORY_PATH" in
    /*) ;;
    *) HISTORY_PATH="$PWD/$HISTORY_PATH" ;;
esac
DATA_DIR="$(dirname "$HISTORY_PATH")"

if [ "$(id -u)" = "0" ]; then
    APP_USER=app
    as_app() { su-exec "$APP_USER" "$@"; }

    # Bind mounts are usually owned by the host user or root. Only entries not
    # yet owned by app are changed, symlinks are not followed and other
    # filesystems are not crossed. chown can legitimately fail (NTFS/SMB/NFS).
    mkdir -p "$VOLUME_DIR"
    if ! find "$VOLUME_DIR" -xdev \( ! -user "$APP_USER" -o ! -group "$APP_USER" \) \
        -exec chown -h "$APP_USER:$APP_USER" {} + 2>/dev/null; then
        echo "[entrypoint] WARNING: cannot chown $VOLUME_DIR to $APP_USER:$APP_USER" >&2
    fi
else
    # Already unprivileged (`--user` / compose `user:`).
    APP_USER="$(id -u):$(id -g)"
    as_app() { "$@"; }
fi

# Checked as the app user, never re-owned (covers a custom HISTORY_FILE).
# shellcheck disable=SC2016 # expanded by the inner shell
if ! as_app sh -c 'mkdir -p "$1" && : > "$1/.write-test.$$" && rm -f "$1/.write-test.$$"' \
    sh "$DATA_DIR" 2>/dev/null; then
    echo "[entrypoint] ERROR: $DATA_DIR is not writable by $APP_USER." >&2
    echo "[entrypoint] Keep HISTORY_FILE under $VOLUME_DIR or fix the host folder permissions for app (uid/gid 1000)." >&2
fi

if [ "$(id -u)" = "0" ]; then
    exec su-exec "$APP_USER" "$@"
fi
exec "$@"
