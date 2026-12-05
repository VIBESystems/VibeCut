#!/usr/bin/env bash
# Verifica end-to-end su Ubuntu 24.04 (container Docker con systemd, nessun server reale toccato):
# installazione → servizi → Nginx → aggiornamenti sequenziali dall'API web → aggiornamento difettoso
# con ripristino automatico → rollback manuale → riavvio del container (avvio automatico).
#   bash scripts/test-ubuntu-docker.sh [release/vibecut-X.Y.Z.tar.gz] [--keep]
set -euo pipefail
cd "$(dirname "$0")/.."
PKG="${1:-release/vibecut-$(cat release/LATEST).tar.gz}"
KEEP=0; [ "${2:-}" = "--keep" ] && KEEP=1
NAME=vibecut-test
HOSTPORT=18080
WORK="$(mktemp -d)"
pass=0; fail=0
ok()   { pass=$((pass+1)); printf '✔ %s\n' "$*"; }
ko()   { fail=$((fail+1)); printf '✘ %s\n' "$*"; }
check() { local d="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$d"; else ko "$d"; fi; }
dx()   { docker exec "$NAME" bash -c "$*"; }
cleanup() { [ $KEEP -eq 1 ] || docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

BASEV="$(tar -xzOf "$PKG" manifest.json | sed -n 's/.*"version": *"\([^"]*\)".*/\1/p')"
echo "### Ubuntu 24.04 (Docker + systemd) – pacchetto $PKG (versione $BASEV)"

# --- pacchetti derivati per la prova degli aggiornamenti (stessa app, manifest diverso)
mkpkg() { # versione requires [rotto]
  local v="$1" req="$2" broken="${3:-}" d="$WORK/src-$1"
  mkdir -p "$d" && tar -xzf "$PKG" -C "$d"
  node -e "const f='$d/manifest.json',m=JSON.parse(require('fs').readFileSync(f));m.version='$v';m.requires='$req';m.changelog='Prova $v';require('fs').writeFileSync(f,JSON.stringify(m,null,2))"
  [ -n "$broken" ] && printf 'console.error("avvio impossibile (pacchetto di prova difettoso)"); process.exit(1);\n' > "$d/server/index.mjs.new" && cat "$d/server/index.mjs" >> /dev/null && \
     node -e "const fs=require('fs');const f='$d/server/index.mjs';fs.writeFileSync(f,fs.readFileSync(f,'utf8').replace('createServer(handler).listen','process.exit(1);createServer(handler).listen'))" && rm "$d/server/index.mjs.new"
  (cd "$d" && COPYFILE_DISABLE=1 tar --format ustar -czf "$WORK/vibecut-$v.tar.gz" manifest.json install.sh INSTALL.md CHANGELOG.md app server deploy)
}
V1="${BASEV%.*}.$(( ${BASEV##*.} + 1 ))"; V2="${BASEV%.*}.$(( ${BASEV##*.} + 2 ))"; V3="${BASEV%.*}.$(( ${BASEV##*.} + 3 ))"
mkpkg "$V1" "$BASEV"; mkpkg "$V2" "$V1"; mkpkg "$V3" "$V2" broken

docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw \
  --tmpfs /run --tmpfs /run/lock -p "$HOSTPORT:8080" vibecut-ubuntu-systemd >/dev/null
for _ in $(seq 1 30); do dx 'systemctl is-system-running 2>/dev/null | grep -qE "running|degraded"' && break; sleep 1; done
check "systemd avviato nel container" dx 'systemctl is-system-running | grep -qE "running|degraded"'

docker cp "$PKG" "$NAME:/root/pkg.tar.gz"
for v in "$V1" "$V2" "$V3"; do docker cp "$WORK/vibecut-$v.tar.gz" "$NAME:/root/"; done

# --- installazione
dx 'mkdir -p /root/inst && tar -xzf /root/pkg.tar.gz -C /root/inst'
if dx 'cd /root/inst && printf "password-di-prova\n" | ./install.sh --port 8080 --admin-password-stdin' > "$WORK/install.log" 2>&1; then ok "install.sh completato"; else ko "install.sh fallito"; tail -30 "$WORK/install.log"; fi
tail -6 "$WORK/install.log" | sed 's/^/    /'
check "servizio vibecut attivo e abilitato all'avvio" dx 'systemctl is-active vibecut && systemctl is-enabled vibecut'
check "agente di aggiornamento in ascolto (path unit)" dx 'systemctl is-active vibecut-updater.path && systemctl is-enabled vibecut-updater.path'
check "backend eseguito come utente non privilegiato" dx '[ "$(ps -o user= -C node | head -1)" = vibecut ]'
check "backend in ascolto solo su 127.0.0.1" dx 'ss -ltnp | grep 8787 | grep -q 127.0.0.1'
check "Nginx: pagina dell'applicazione (dall'host, porta $HOSTPORT)" bash -c "curl -fsS http://127.0.0.1:$HOSTPORT/ | grep -q '<title>VibeCut'"
WASM="$(dx 'ls /opt/vibecut/current/app/assets/ | grep wasm$' | head -1)"
check "Nginx: WebAssembly servito come application/wasm" bash -c "curl -fsSI http://127.0.0.1:$HOSTPORT/assets/$WASM | grep -qi 'content-type: application/wasm'"
check "Nginx: /api/health tramite proxy" bash -c "curl -fsS http://127.0.0.1:$HOSTPORT/api/health | grep -q '\"version\":\"$BASEV\"'"
check "file di configurazione e permessi (admin.json 640 root:vibecut)" dx '[ "$(stat -c "%a %U:%G" /etc/vibecut/admin.json)" = "640 root:vibecut" ]'
check "comando vibecut status" dx "vibecut status | grep -q '\"installed\": \"$BASEV\"'"
check "reinstallazione senza --reinstall rifiutata" bash -c "! docker exec $NAME bash -c 'cd /root/inst && ./install.sh --yes' >/dev/null 2>&1"

# --- aggiornamenti sequenziali dall'interfaccia web (API)
J="$WORK/cj"
curl -fsS -c "$J" -H 'content-type: application/json' -d '{"password":"password-di-prova"}' "http://127.0.0.1:$HOSTPORT/api/auth/login" >/dev/null && ok "accesso amministratore via Nginx" || ko "accesso amministratore"
for v in "$V2" "$V1"; do # caricati in ordine sparso
  curl -fsS -b "$J" --data-binary @"$WORK/vibecut-$v.tar.gz" "http://127.0.0.1:$HOSTPORT/api/updates/upload?name=vibecut-$v.tar.gz" >/dev/null && ok "caricato vibecut-$v.tar.gz" || ko "caricamento $v"
done
R="$(curl -fsS -b "$J" -H 'content-type: application/json' -d "{\"version\":\"$V2\"}" "http://127.0.0.1:$HOSTPORT/api/updates/apply")"
echo "    risposta: $R"
# stato atteso dall'ultima risposta di /api/updates/status (senza passare il JSON nella riga di comando)
is_state() { printf '%s' "$S" | grep -q "\"state\":\"$1\""; }
health_is() { curl -fsS "http://127.0.0.1:$HOSTPORT/api/health" | grep -q "\"version\":\"$1\""; }
waitstate() { for _ in $(seq 1 90); do S="$(curl -fsS "http://127.0.0.1:$HOSTPORT/api/updates/status" 2>/dev/null || true)"; echo "$S" | grep -qE '"state": ?"(success|failed)"' && break; sleep 1; done; echo "$S"; }
S="$(waitstate)"
check "aggiornamento sequenziale $BASEV → $V1 → $V2 completato" eval 'is_state success && health_is "$V2"'
check "backup della configurazione prima di ogni passo (2)" dx '[ "$(ls /var/backups/vibecut/*-pre-*.tar.gz | wc -l)" -ge 2 ]'
check "backup contiene /etc/vibecut e il sito Nginx" dx 'tar -tzf "$(ls /var/backups/vibecut/*-pre-*.tar.gz | tail -1)" --absolute-names | grep -q /etc/nginx/sites-available/vibecut'
check "release conservate e link current" dx "readlink /opt/vibecut/current | grep -q $V2 && ls /opt/vibecut/releases | grep -q $BASEV"

# --- aggiornamento difettoso: il backend non parte → ripristino automatico
curl -fsS -b "$J" --data-binary @"$WORK/vibecut-$V3.tar.gz" "http://127.0.0.1:$HOSTPORT/api/updates/upload?name=vibecut-$V3.tar.gz" >/dev/null
curl -fsS -b "$J" -H 'content-type: application/json' -d "{\"version\":\"$V3\"}" "http://127.0.0.1:$HOSTPORT/api/updates/apply" >/dev/null
sleep 2; S="$(waitstate)"
echo "    stato: $(echo "$S" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(j.state+" – "+j.message)})')"
check "aggiornamento difettoso a $V3: errore segnalato e ripristino automatico di $V2" eval 'is_state failed && health_is "$V2"'

# --- rollback manuale dall'interfaccia
curl -fsS -b "$J" -X POST "http://127.0.0.1:$HOSTPORT/api/updates/rollback" >/dev/null
sleep 2; S="$(waitstate)"
check "rollback manuale a $V1" eval 'is_state success && health_is "$V1"'
# --- di nuovo avanti con la riga di comando
check "aggiornamento da riga di comando (sudo vibecut update $V2)" dx "vibecut update $V2 && curl -fsS http://127.0.0.1:8080/api/health | grep -q '\"version\":\"$V2\"'"
check "registro degli aggiornamenti" dx 'grep -q "ripristinata la versione" /var/lib/vibecut/updater/update.log'

# --- riavvio del container: avvio automatico dei servizi
docker restart "$NAME" >/dev/null
for _ in $(seq 1 40); do curl -fsS "http://127.0.0.1:$HOSTPORT/api/health" >/dev/null 2>&1 && break; sleep 1; done
check "dopo il riavvio: servizi ripartiti da soli, versione $V2" bash -c "curl -fsS http://127.0.0.1:$HOSTPORT/api/health | grep -q '\"version\":\"$V2\"'"

echo
echo "$pass/$((pass+fail)) superati — Installazione e aggiornamenti su Ubuntu 24.04 (Docker)"
[ $KEEP -eq 1 ] && echo "Container lasciato attivo: http://127.0.0.1:$HOSTPORT/ (docker rm -f $NAME per rimuoverlo)"
[ $fail -eq 0 ]
