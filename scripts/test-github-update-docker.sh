#!/usr/bin/env bash
# Verifica degli aggiornamenti da GitHub su Ubuntu 24.04 (Docker + systemd):
#  installazione della versione di partenza → aggiornamento alla versione con supporto GitHub →
#  finto GitHub nel container con due Release successive → notifica → download verificato e
#  installazione in sequenza dall'API → controllo contro il GitHub reale.
#   bash scripts/test-github-update-docker.sh <pacchetto-partenza> <pacchetto-github> [--ui]
#   --ui: si ferma prima dell'installazione (per provarla dall'interfaccia) e lascia il container attivo
set -euo pipefail
cd "$(dirname "$0")/.."
START="$1"; NEW="$2"; UI=0; [ "${3:-}" = "--ui" ] && UI=1
NAME=vibecut-gh; HP=18082; WORK="$(mktemp -d)"
pass=0; fail=0
ok() { pass=$((pass+1)); printf '✔ %s\n' "$*"; }
ko() { fail=$((fail+1)); printf '✘ %s\n' "$*"; }
check() { local d="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$d"; else ko "$d"; fi; }
dx() { docker exec "$NAME" bash -c "$*"; }
api() { curl -fsS -b "$WORK/cj" -c "$WORK/cj" "$@"; }
health_is() { curl -fsS "http://127.0.0.1:$HP/api/health" | grep -q "\"version\":\"$1\""; }
cleanup() { [ $UI -eq 1 ] || [ -n "${KEEP:-}" ] || docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
ver() { tar -xzOf "$1" manifest.json | sed -n 's/.*"version": *"\([^"]*\)".*/\1/p'; }
V0="$(ver "$START")"; VN="$(ver "$NEW")"
V1="${VN%.*}.$(( ${VN##*.} + 1 ))"; V2="${VN%.*}.$(( ${VN##*.} + 2 ))"
echo "### Aggiornamenti da GitHub – $V0 → $VN, poi Release simulate $V1 e $V2"

# pacchetti simulati (stessa app, manifest diverso) e finto GitHub
mkpkg() { local v="$1" req="$2" d="$WORK/src-$1"; mkdir -p "$d" && tar -xzf "$NEW" -C "$d"
  node -e "const f='$d/manifest.json',m=JSON.parse(require('fs').readFileSync(f));m.version='$v';m.requires='$req';m.changelog='### Corretto\n- Release di prova $v';require('fs').writeFileSync(f,JSON.stringify(m,null,2))"
  (cd "$d" && COPYFILE_DISABLE=1 tar --format ustar -czf "$WORK/mock/dl/vibecut-$v.tar.gz" manifest.json install.sh INSTALL.md CHANGELOG.md app server deploy)
  (cd "$WORK/mock/dl" && shasum -a 256 "vibecut-$v.tar.gz" > "vibecut-$v.tar.gz.sha256"); }
mkdir -p "$WORK/mock/dl"; mkpkg "$V1" "$VN"; mkpkg "$V2" "$V1"
node -e "
const fs=require('fs'),d='$WORK/mock/dl';
const rel=(v)=>({tag_name:'v'+v,name:'VibeCut '+v,draft:false,prerelease:false,published_at:new Date().toISOString(),body:'### Corretto\n- Release di prova '+v,html_url:'https://github.com/VIBESystems/VibeCut/releases/tag/v'+v,
 assets:['vibecut-'+v+'.tar.gz','vibecut-'+v+'.tar.gz.sha256'].map(n=>({name:n,size:fs.statSync(d+'/'+n).size,browser_download_url:'http://127.0.0.1:9999/dl/'+n}))});
fs.writeFileSync('$WORK/mock/releases.json',JSON.stringify([rel('$V2'),rel('$V1')]));"
cat > "$WORK/mock/server.js" <<'EOF'
const http = require('http'), fs = require('fs'), path = require('path');
http.createServer((q, r) => {
  if (q.url.startsWith('/repos/')) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(fs.readFileSync(__dirname + '/releases.json')); }
  const f = path.join(__dirname, 'dl', path.basename(q.url));
  if (q.url.startsWith('/dl/') && fs.existsSync(f)) { r.writeHead(200); return r.end(fs.readFileSync(f)); }
  r.writeHead(404); r.end();
}).listen(9999, '127.0.0.1');
EOF

docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /run/lock -p "$HP:80" vibecut-ubuntu-systemd >/dev/null
for _ in $(seq 1 30); do dx 'systemctl is-system-running 2>/dev/null | grep -qE "running|degraded"' && break; sleep 1; done
docker cp "$START" "$NAME:/root/start.tar.gz"; docker cp "$NEW" "$NAME:/root/vibecut-$VN.tar.gz"; docker cp "$WORK/mock" "$NAME:/srv/mockgh"
dx 'mkdir -p /root/i && tar -xzf /root/start.tar.gz -C /root/i && cd /root/i && printf "password-di-prova\n" | ./install.sh --port 80 --admin-password-stdin >/dev/null 2>&1'
check "installata la versione di partenza $V0" health_is "$V0"
check "aggiornamento manuale a $VN (vibecut update)" dx "vibecut update /root/vibecut-$VN.tar.gz"
check "versione $VN in funzione" health_is "$VN"

# punta il backend al finto GitHub
dx 'nohup node /srv/mockgh/server.js >/dev/null 2>&1 & sleep 1; printf "VIBECUT_UPDATE_API=http://127.0.0.1:9999\nVIBECUT_UPDATE_REPO=test/vibecut\n" >> /etc/vibecut/vibecut.env; systemctl restart vibecut'
for _ in $(seq 1 20); do health_is "$VN" && break; sleep 1; done
api -H 'content-type: application/json' -d '{"password":"password-di-prova"}' "http://127.0.0.1:$HP/api/auth/login" >/dev/null && ok "accesso amministratore" || ko "accesso amministratore"
api -X POST "http://127.0.0.1:$HP/api/updates/remote/check" > "$WORK/chk.json"
check "controllo GitHub: disponibili $V1 e $V2 con note di rilascio" grep -q "\"releases\":\[{\"version\":\"$V1\".*\"version\":\"$V2\"" "$WORK/chk.json"
curl -fsS "http://127.0.0.1:$HP/api/updates/remote" > "$WORK/pub.json"
check "notifica pubblica: available, latest $V2, senza dettagli" bash -c "grep -q '\"available\":true' '$WORK/pub.json' && grep -q '\"latest\":\"$V2\"' '$WORK/pub.json' && ! grep -q releases '$WORK/pub.json'"
if [ $UI -eq 1 ]; then
  echo "Container pronto per la prova dall'interfaccia: http://127.0.0.1:$HP/ (docker rm -f $NAME per rimuoverlo)"; exit 0
fi
api -H 'content-type: application/json' -d "{\"version\":\"$V2\"}" "http://127.0.0.1:$HP/api/updates/remote/install" >/dev/null && ok "Scarica e installa $V2 avviato" || ko "avvio installazione"
for _ in $(seq 1 90); do S="$(curl -fsS "http://127.0.0.1:$HP/api/updates/status" 2>/dev/null || true)"; printf '%s' "$S" | grep -qE '"state":"(success|failed)"' && break; sleep 1; done
echo "    stato: $(printf '%s' "$S" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(j.state+" – "+(j.message??""))})')"
check "installazione in sequenza $VN → $V1 → $V2 completata" bash -c "printf '%s' '$S' | grep -q '\"state\":\"success\"' && curl -fsS http://127.0.0.1:$HP/api/health | grep -q '\"version\":\"$V2\"'"
check "pacchetti scaricati e verificati in incoming" dx "ls /var/lib/vibecut/updates/incoming/vibecut-$V1.tar.gz /var/lib/vibecut/updates/incoming/vibecut-$V2.tar.gz"
check "backup prima di ogni passo" dx "ls /var/backups/vibecut/*pre-$V1* /var/backups/vibecut/*pre-$V2*"
curl -fsS "http://127.0.0.1:$HP/api/updates/remote" > "$WORK/pub2.json"
check "dopo l'aggiornamento la notifica sparisce" grep -q '"available":false' "$WORK/pub2.json"

# GitHub reale
dx 'sed -i "/^VIBECUT_UPDATE_API=/d;/^VIBECUT_UPDATE_REPO=test/d" /etc/vibecut/vibecut.env; systemctl restart vibecut'
for _ in $(seq 1 20); do health_is "$V2" && break; sleep 1; done
api -H 'content-type: application/json' -d '{"password":"password-di-prova"}' "http://127.0.0.1:$HP/api/auth/login" >/dev/null || true
api -X POST "http://127.0.0.1:$HP/api/updates/remote/check" > "$WORK/real.json" || true
echo "    GitHub reale: $(node -e "const j=require('$WORK/real.json');console.log('repo '+j.repo+', errore: '+j.error+', disponibili: '+(j.releases||[]).map(r=>r.version).join(',')||'nessuno')")"
check "GitHub reale (VIBESystems/VibeCut) interrogato senza errori" node -e "const j=require('$WORK/real.json');process.exit(j.repo==='VIBESystems/VibeCut'&&j.error===null&&j.checkedAt?0:1)"

echo; echo "$pass/$((pass+fail)) superati — Aggiornamenti da GitHub (Ubuntu 24.04, Docker)"
[ $fail -eq 0 ]
