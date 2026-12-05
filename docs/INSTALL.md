# VibeCut – Installazione, configurazione, aggiornamento e ripristino (Ubuntu)

VibeCut è un'applicazione web: **tutta l'elaborazione dei modelli 3D avviene nel browser** dell'utente
(Web Worker + WebAssembly). Il server distribuisce i file statici e offre un piccolo backend di servizio
(versione, stato, aggiornamenti). **I modelli non vengono mai inviati al server**; i progetti sono
salvati nel browser (IndexedDB).

Verificato su **Ubuntu 24.04** (container Docker con systemd, vedi "Verifica" in fondo). Ubuntu 22.04
**non verificato** (richiede di installare prima Node.js ≥ 18, vedi "Requisiti").

## Requisiti
- Ubuntu 24.04 LTS (amd64 o arm64), accesso root (sudo).
- Pacchetti installati automaticamente da `install.sh`: `nginx`, `nodejs` (≥ 18; Ubuntu 24.04 fornisce
  la 18.19), `tar`, `curl`. Nessun pacchetto npm sul server, nessun database.
- Su Ubuntu 22.04 il Node.js dei repository è troppo vecchio: installare prima Node ≥ 18 (es. dai
  pacchetti NodeSource); `install.sh` lo rileva e non lo sostituisce.
- Browser degli utenti: Chrome/Edge/Firefox/Safari recenti con WebAssembly e Web Worker.

## Struttura sul server
| Percorso | Contenuto |
|---|---|
| `/opt/vibecut/releases/<versione>/` | release complete (app statica, backend, file di deploy, manifest) |
| `/opt/vibecut/current` | link simbolico alla release in uso (cambio atomico) |
| `/etc/vibecut/vibecut.env` | configurazione del backend |
| `/etc/vibecut/admin.json` | hash scrypt della password amministratore |
| `/etc/vibecut/install.conf` | porta web scelta all'installazione |
| `/etc/nginx/sites-available/vibecut` | sito Nginx |
| `/var/lib/vibecut/updates/incoming/` | pacchetti di aggiornamento caricati |
| `/var/lib/vibecut/updater/` | stato, registro e richieste dell'agente di aggiornamento |
| `/var/backups/vibecut/` | backup della configurazione prima di ogni installazione/aggiornamento/ripristino |
| `/usr/local/bin/vibecut` | comandi di amministrazione |

Servizi systemd: `vibecut.service` (backend, utente non privilegiato `vibecut`, avvio automatico),
`vibecut-updater.path` + `vibecut-updater.service` (agente di aggiornamento, root, attivato solo da una
richiesta), `nginx`.

## Installazione
```bash
# copiare il pacchetto sul server, poi:
mkdir vibecut-1.0.0 && tar -xzf vibecut-1.0.0.tar.gz -C vibecut-1.0.0
cd vibecut-1.0.0
sudo ./install.sh --port 8080
```
Opzioni: `--port N` porta HTTP di Nginx (predefinita 8080), `--backend-port N` porta locale del backend
(8787), `--admin-password-stdin` legge la password amministratore da stdin, `--yes` nessuna domanda (se
manca la password ne genera una e la salva in `/root/vibecut-admin-password.txt`), `--reinstall`.

Al termine lo script verifica che Nginx serva l'applicazione e che il backend risponda, e stampa gli
indirizzi di rete (es. `http://192.168.1.50:8080/`).

Con `--port 80` il sito Nginx predefinito di Ubuntu viene disattivato (resta in `sites-available`).

## Accesso dalla rete e dall'esterno
- In rete locale: `http://<ip-del-server>:<porta>/`.
- Dall'esterno tramite il **reverse proxy / tunnel già esistente**: puntarlo a `http://<ip-del-server>:<porta>/`.
  Nginx inoltra `X-Forwarded-For` e `X-Forwarded-Proto` ricevuti dal proxy al backend (limitazione dei
  tentativi di accesso per IP reale; cookie `Secure` quando il proxy usa HTTPS).
- L'applicazione usa percorsi **relativi**: funziona sia alla radice di un dominio sia sotto un
  sottopercorso del proxy (es. `https://esempio.it/vibecut/`, purché il proxy rimuova il prefisso).
- Nota sui browser: alcune funzioni del browser richiedono HTTPS (o localhost). VibeCut non le richiede:
  i progetti usano IndexedDB, disponibile anche via HTTP. Con HTTPS dal proxy, il browser può inoltre
  rendere persistente l'archivio dei progetti.

## Configurazione (`/etc/vibecut/vibecut.env`)
| Variabile | Predefinito | Significato |
|---|---|---|
| `VIBECUT_PORT` | 8787 | porta locale del backend (Nginx vi inoltra `/api/`) |
| `VIBECUT_HOST` | 127.0.0.1 | indirizzo di ascolto del backend (lasciare locale) |
| `VIBECUT_TRUST_PROXY` | 1 | usa `X-Forwarded-*` (dietro Nginx) |
| `VIBECUT_MAX_UPLOAD_MB` | 300 | dimensione massima di un pacchetto caricato dall'interfaccia |
| `VIBECUT_UPDATE_REPO` | VIBESystems/VibeCut | repository GitHub delle Release; vuoto = aggiornamenti da GitHub disattivati |
| `VIBECUT_UPDATE_CHECK_HOURS` | 6 | intervallo dei controlli automatici (0 = solo "Controlla ora") |
| `VIBECUT_UPDATE_PRERELEASE` | 0 | 1 = considera anche le pre-release |
| `VIBECUT_GITHUB_TOKEN` | — | solo se il repository diventa privato (token in sola lettura) |

Dopo una modifica: `sudo systemctl restart vibecut`. Per cambiare la porta web modificare
`/etc/nginx/sites-available/vibecut` (`listen`) e `sudo systemctl reload nginx`.

## Comandi
```
vibecut status                      # versione installata, release precedente, stato ultimo aggiornamento
vibecut version                     # manifest della versione in uso
sudo vibecut update <pacchetto.tar.gz | versione>
sudo vibecut rollback               # torna alla versione precedente
sudo vibecut password               # cambia la password amministratore
sudo vibecut backup                 # backup manuale della configurazione
vibecut logs [n]                    # registro del backend, dell'agente e degli aggiornamenti
```
Registri: `journalctl -u vibecut`, `journalctl -u vibecut-updater`, `/var/lib/vibecut/updater/update.log`
(ruotato mensilmente da logrotate), `/var/log/nginx/vibecut.{access,error}.log` (rotazione di Nginx).

## Aggiornamenti
I pacchetti `vibecut-X.Y.Z.tar.gz` seguono il Semantic Versioning e contengono `manifest.json` con
`version`, `requires` (versione da cui aggiornano), data e note (dal `CHANGELOG.md`). Gli aggiornamenti
sono **sequenziali**: per passare dalla 1.0.0 alla 1.2.0 servono tutti i pacchetti intermedi
(1.0.0→1.1.0→1.2.0), che vengono applicati in ordine automaticamente.

**Da GitHub (dalla 1.1.0, consigliato)**: il server controlla le Release del repository ogni 6 ore
(il primo controllo 30 s dopo l'avvio). Quando c'è una versione più recente, tutti gli utenti vedono nella
barra superiore la notifica **"Aggiornamento X.Y.Z disponibile"**. L'amministratore la apre, accede con la
password, legge le note di rilascio e preme **Scarica e installa**: il server scarica i pacchetti di tutte
le versioni intermedie, verifica lo **SHA-256** (file `.sha256` della Release) e il manifest, poi l'agente li
installa in sequenza con backup e ripristino automatico. *Controlla ora* forza un controllo. Serve che il
server raggiunga `https://api.github.com` e `https://github.com` (uscita HTTPS); nessun dato dei modelli
viene inviato, solo richieste anonime di lettura delle Release (limite GitHub: 60 richieste/ora per IP).

**Caricamento manuale dall'interfaccia** (pulsante ⓘ → accesso con la password amministratore → *Installazione manuale*):
1. *Carica pacchetto…* (uno o più, in qualsiasi ordine);
2. *Aggiorna alla X.Y.Z*: il backend scrive una richiesta; l'agente (root) la esegue;
3. la finestra mostra l'avanzamento e il registro; al termine ricaricare la pagina.

**Da riga di comando**: `sudo vibecut update vibecut-1.1.0.tar.gz`.

Per ogni passo l'agente: verifica il pacchetto (manifest, versione richiesta, file essenziali) → lo
estrae in `/opt/vibecut/releases/<versione>` → **backup** della configurazione in `/var/backups/vibecut/`
→ cambio atomico del link `current` → aggiorna le unità systemd se cambiate → riavvia il backend →
**controllo di salute** (`/api/health` deve rispondere con la nuova versione entro 30 s). Se il
controllo fallisce, **ripristina automaticamente** la versione precedente e lo segnala. Vengono
conservate le ultime 3 release (sempre almeno quella in uso e la precedente).

Sicurezza: il backend web gira come utente non privilegiato e non esegue comandi; scrive solo una
richiesta JSON (`apply` con versione validata, o `rollback`). L'agente esegue solo queste operazioni
predefinite sui pacchetti presenti in `incoming/`.

## Ripristino (rollback)
- Automatico in caso di errore durante l'aggiornamento.
- Manuale: `sudo vibecut rollback` o *Torna alla versione precedente* nell'interfaccia. Un secondo
  rollback torna alla versione da cui si era ripristinato.
- Configurazione: i backup `.tar.gz` in `/var/backups/vibecut/` contengono `/etc/vibecut` e il sito
  Nginx (percorsi assoluti): `sudo tar -xzf <backup> --absolute-names` e riavviare i servizi.

## Creare un pacchetto (sviluppo)
```bash
# descrivere le modifiche in CHANGELOG.md sotto "## [Non rilasciato]", poi:
npm run release -- patch        # o minor / major: test, build, release/vibecut-X.Y.Z.tar.gz (+ .sha256)
npm run release -- --first      # pacchetto della versione attuale senza prerequisiti (prima installazione)
npm run release -- minor --publish   # come sopra + commit, tag vX.Y.Z, push e Release su GitHub (richiede `gh`)
```
Con `--publish` la nuova versione compare come aggiornamento disponibile su tutte le installazioni ≥ 1.1.0
entro l'intervallo di controllo (o subito con *Controlla ora*). Le installazioni 1.0.x vanno portate alla
1.1.0 una volta con il caricamento manuale o `sudo vibecut update`.

## Disinstallazione
```bash
sudo systemctl disable --now vibecut vibecut-updater.path
sudo rm -f /etc/systemd/system/vibecut*.{service,path} /etc/nginx/sites-enabled/vibecut /etc/nginx/sites-available/vibecut /etc/logrotate.d/vibecut /usr/local/bin/vibecut
sudo systemctl daemon-reload && sudo systemctl reload nginx
sudo rm -rf /opt/vibecut /var/lib/vibecut /etc/vibecut   # i backup restano in /var/backups/vibecut
sudo userdel vibecut
```
I progetti degli utenti sono nei loro browser e non sono toccati.
