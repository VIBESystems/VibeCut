#!/usr/bin/env bash
# VibeCut – installazione su Ubuntu (22.04 / 24.04).
# Da eseguire come root nella cartella estratta del pacchetto vibecut-X.Y.Z.tar.gz:
#   sudo ./install.sh [--port 8080] [--backend-port 8787] [--admin-password-stdin] [--yes]
# Per gli aggiornamenti successivi usare `sudo vibecut update <pacchetto>` o l'interfaccia web.
set -euo pipefail

PORT=8080
BACKEND_PORT=8787
YES=0
PW_STDIN=0
REINSTALL=0
while [ $# -gt 0 ]; do
  case "$1" in
    --port) PORT="$2"; shift 2 ;;
    --backend-port) BACKEND_PORT="$2"; shift 2 ;;
    --admin-password-stdin) PW_STDIN=1; shift ;;
    --yes|-y) YES=1; shift ;;
    --reinstall) REINSTALL=1; shift ;;
    -h|--help) sed -n '2,6p' "$0"; exit 0 ;;
    *) echo "Opzione sconosciuta: $1" >&2; exit 1 ;;
  esac
done

SRC="$(cd "$(dirname "$0")" && pwd)"
ROOT=/opt/vibecut
ETC=/etc/vibecut
STATE=/var/lib/vibecut
BACKUPS=/var/backups/vibecut
info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mERRORE:\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "eseguire con sudo / come root."
[ -f "$SRC/manifest.json" ] && [ -f "$SRC/app/index.html" ] && [ -f "$SRC/server/index.mjs" ] || die "eseguire install.sh dalla cartella estratta del pacchetto."
[[ "$PORT" =~ ^[0-9]+$ ]] && [ "$PORT" -ge 1 ] && [ "$PORT" -le 65535 ] || die "porta non valida: $PORT"
[[ "$BACKEND_PORT" =~ ^[0-9]+$ ]] || die "porta del backend non valida"
[ "$PORT" != "$BACKEND_PORT" ] || die "la porta web e quella del backend devono essere diverse"

if [ -r /etc/os-release ]; then . /etc/os-release; fi
if [ "${ID:-}" != "ubuntu" ]; then warn "sistema non Ubuntu (${PRETTY_NAME:-sconosciuto}): installazione non verificata."; fi

VERSION="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$SRC/manifest.json" | head -1)"
[ -n "$VERSION" ] || die "versione non leggibile da manifest.json"

if [ -L "$ROOT/current" ] && [ "$REINSTALL" -eq 0 ]; then
  die "VibeCut è già installato ($(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' $ROOT/current/manifest.json | head -1)). Per aggiornare: sudo vibecut update <pacchetto>. Per reinstallare: --reinstall."
fi

info "Installazione di VibeCut $VERSION (porta web $PORT, backend 127.0.0.1:$BACKEND_PORT)"

# ---------------------------------------------------------------- dipendenze di sistema
need_node=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
  [ "$NODE_MAJOR" -ge 18 ] && need_node=0
fi
PKGS="nginx tar ca-certificates curl"
[ $need_node -eq 1 ] && PKGS="$PKGS nodejs"
info "Pacchetti di sistema: $PKGS"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq $PKGS >/dev/null
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 18 ] || die "serve Node.js ≥ 18 (trovato $(node -v))."
[ -x /usr/bin/node ] || ln -sf "$(command -v node)" /usr/bin/node

# ---------------------------------------------------------------- utente e cartelle
id vibecut >/dev/null 2>&1 || useradd --system --home-dir "$STATE" --shell /usr/sbin/nologin vibecut
install -d -m 755 "$ROOT" "$ROOT/releases" "$STATE" "$STATE/updater"
install -d -m 755 -o vibecut -g vibecut "$STATE/updates" "$STATE/updates/incoming" "$STATE/updater/requests"
install -d -m 700 -o vibecut -g vibecut "$STATE/auth"
install -d -m 750 -o root -g vibecut "$ETC"
install -d -m 700 "$BACKUPS"

# backup della configurazione esistente (reinstallazione)
if [ -d "$ETC" ] && [ -n "$(ls -A "$ETC" 2>/dev/null)" ]; then
  B="$BACKUPS/$(date +%Y-%m-%dT%H-%M-%S)-install.tar.gz"
  tar -czf "$B" --absolute-names "$ETC" $( [ -f /etc/nginx/sites-available/vibecut ] && echo /etc/nginx/sites-available/vibecut ) 2>/dev/null || true
  info "Backup della configurazione esistente: $B"
fi

# ---------------------------------------------------------------- release
REL="$ROOT/releases/$VERSION"
rm -rf "$REL.tmp"
mkdir -p "$REL.tmp"
cp -a "$SRC/manifest.json" "$SRC/app" "$SRC/server" "$SRC/deploy" "$REL.tmp/"
[ -f "$SRC/CHANGELOG.md" ] && cp "$SRC/CHANGELOG.md" "$REL.tmp/"
chown -R root:root "$REL.tmp"
chmod -R u=rwX,go=rX "$REL.tmp"
rm -rf "$REL"
mv "$REL.tmp" "$REL"
ln -sfn "$REL" "$ROOT/.current-new"
mv -T "$ROOT/.current-new" "$ROOT/current"

# ---------------------------------------------------------------- configurazione
if [ ! -f "$ETC/vibecut.env" ]; then
  sed -e "s/^VIBECUT_PORT=.*/VIBECUT_PORT=$BACKEND_PORT/" "$SRC/deploy/vibecut.env.example" > "$ETC/vibecut.env"
else
  sed -i -e "s/^VIBECUT_PORT=.*/VIBECUT_PORT=$BACKEND_PORT/" "$ETC/vibecut.env"
fi
chown root:vibecut "$ETC/vibecut.env"; chmod 640 "$ETC/vibecut.env"
printf 'WEB_PORT=%s\n' "$PORT" > "$ETC/install.conf"

if [ ! -f "$ETC/admin.json" ] || [ $PW_STDIN -eq 1 ]; then
  if [ $PW_STDIN -eq 1 ]; then
    IFS= read -r PW || true
  elif [ -t 0 ] && [ $YES -eq 0 ]; then
    read -r -s -p "Password amministratore per gli aggiornamenti (min. 8 caratteri): " PW; echo
  else
    PW="$(head -c 18 /dev/urandom | base64 | tr -d '/+=' | head -c 20)"
    umask 077; printf '%s\n' "$PW" > /root/vibecut-admin-password.txt
    warn "Password amministratore generata e salvata in /root/vibecut-admin-password.txt (cambiarla con: sudo vibecut password)."
  fi
  printf '%s' "$PW" | node "$ROOT/current/server/updater.mjs" set-password
  unset PW
fi

# ---------------------------------------------------------------- Nginx
sed -e "s/__PORT__/$PORT/g" -e "s/__BACKEND_PORT__/$BACKEND_PORT/g" "$SRC/deploy/nginx/vibecut.conf.template" > /etc/nginx/sites-available/vibecut
ln -sfn /etc/nginx/sites-available/vibecut /etc/nginx/sites-enabled/vibecut
if [ "$PORT" = "80" ] && [ -L /etc/nginx/sites-enabled/default ]; then
  warn "La porta 80 è usata dal sito Nginx predefinito: lo disattivo (rimane in sites-available/default)."
  rm -f /etc/nginx/sites-enabled/default
fi
nginx -t -q || die "configurazione Nginx non valida (vedi nginx -t)."

# ---------------------------------------------------------------- systemd, log, comandi
cp "$SRC"/deploy/systemd/*.service "$SRC"/deploy/systemd/*.path /etc/systemd/system/
install -m 644 "$SRC/deploy/logrotate.vibecut" /etc/logrotate.d/vibecut
install -m 755 "$SRC/deploy/vibecut-cli.sh" /usr/local/bin/vibecut
systemctl daemon-reload
systemctl enable --now nginx >/dev/null 2>&1 || true
systemctl reload nginx || systemctl restart nginx
systemctl enable vibecut.service vibecut-updater.path >/dev/null 2>&1
systemctl restart vibecut.service
systemctl restart vibecut-updater.path

# ---------------------------------------------------------------- verifica
info "Verifica del servizio…"
ok=0
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:$PORT/api/health" 2>/dev/null | grep -q "\"version\":\"$VERSION\""; then ok=1; break; fi
  sleep 1
done
[ $ok -eq 1 ] || die "il servizio non risponde: controllare 'journalctl -u vibecut' e '/var/log/nginx/vibecut.error.log'."
curl -fsS "http://127.0.0.1:$PORT/" | grep -q "<title>VibeCut" || die "Nginx non serve l'applicazione."

info "VibeCut $VERSION installato."
for ip in $(hostname -I 2>/dev/null); do
  case "$ip" in *:*) echo "    http://[$ip]:$PORT/" ;; *) echo "    http://$ip:$PORT/" ;; esac
done
echo "    Comandi: vibecut status | update <pacchetto> | rollback | password | backup | logs"
