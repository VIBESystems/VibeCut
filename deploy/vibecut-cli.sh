#!/bin/sh
# VibeCut – comandi di amministrazione (installato in /usr/local/bin/vibecut)
set -e
NODE=/usr/bin/node
UPD=/opt/vibecut/current/server/updater.mjs
need_root() { [ "$(id -u)" -eq 0 ] || { echo "Eseguire con sudo." >&2; exit 1; }; }
case "$1" in
  status)   $NODE $UPD status ;;
  version)  cat /opt/vibecut/current/manifest.json ;;
  update)   need_root; [ -n "$2" ] || { echo "uso: vibecut update <pacchetto.tar.gz | versione>" >&2; exit 1; }; $NODE $UPD apply "$2" ;;
  rollback) need_root; $NODE $UPD rollback ;;
  password) need_root; printf "Nuova password amministratore: " >&2; stty -echo 2>/dev/null || true; read -r PW; stty echo 2>/dev/null || true; echo >&2; printf '%s' "$PW" | $NODE $UPD set-password ;;
  backup)   need_root; $NODE $UPD backup ;;
  logs)     journalctl -u vibecut -u vibecut-updater -n "${2:-100}" --no-pager; echo "--- /var/lib/vibecut/updater/update.log"; tail -n 40 /var/lib/vibecut/updater/update.log 2>/dev/null || true ;;
  *) echo "uso: vibecut {status|version|update <pacchetto|versione>|rollback|password|backup|logs [n]}"; exit 1 ;;
esac
