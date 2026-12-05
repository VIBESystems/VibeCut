# VibeCut – Rapporto Fase 10 · Installazione su Ubuntu e aggiornamenti

Istruzioni operative complete: **`docs/INSTALL.md`**.

## Realizzato
- **Backend di servizio** (`server/index.mjs`, solo moduli standard di Node ≥ 18, nessuna dipendenza):
  `/api/health`, `/api/version`, accesso amministratore (`/api/auth/*`: password scrypt, cookie
  HttpOnly + SameSite=Strict + Secure dietro HTTPS, sessioni salvate come hash e mantenute dopo i
  riavvii, 5 tentativi/minuto per IP reale da `X-Forwarded-For`), pacchetti (`/api/updates`: elenco,
  caricamento con verifica del manifest, richiesta di aggiornamento/ripristino, stato e registro).
  Nessuna elaborazione di modelli: il backend non riceve mai geometrie.
- **Agente di aggiornamento** (`server/updater.mjs`, root, attivato da `vibecut-updater.path`): il
  backend non esegue comandi, scrive solo una richiesta JSON; l'agente esegue solo `apply <versione>` o
  `rollback`. Per ogni pacchetto della catena **sequenziale** (`requires`): verifica → estrazione in
  `releases/<v>` → **backup** della configurazione → cambio atomico di `current` → unità systemd
  aggiornate se cambiate → riavvio → **controllo di salute** → in caso di errore **ripristino automatico**
  (e rimozione della release difettosa). Conserva 3 release. Anche CLI: `vibecut status|update|rollback|password|backup|logs`.
- **Installazione** (`deploy/install.sh`): Nginx + Node dai repository Ubuntu, utente di sistema
  `vibecut`, cartelle e permessi, configurazione `/etc/vibecut/vibecut.env`, password amministratore
  (richiesta, da stdin o generata), sito Nginx sulla porta scelta (compressione, cache dei file con hash,
  `application/wasm`, `X-Forwarded-*` inoltrati), servizi systemd con avvio automatico e protezioni
  (`ProtectSystem=strict`, `NoNewPrivileges`…), logrotate, verifica finale.
- **Pacchetti** (`npm run release`): `vibecut-X.Y.Z.tar.gz` + `.sha256`, con `manifest.json` (versione
  SemVer, `requires`, data, note estratte da `CHANGELOG.md`), app statica, backend, file di deploy,
  `install.sh`, `INSTALL.md`. Il comando incrementa la versione e chiude la sezione "Non rilasciato".
- **Interfaccia**: finestra ⓘ *Informazioni e aggiornamenti* (versione dell'interfaccia e del server,
  avviso se la pagina è di un'altra versione, accesso, caricamento pacchetti, aggiornamento con
  avanzamento e registro, ritorno alla versione precedente, novità della versione).
- App servita con **percorsi relativi**: funziona alla radice o sotto un sottopercorso del reverse proxy esistente.

## Verifiche
**`npm run test:server` (11/11)**: SemVer, catena sequenziale e salti rifiutati, lettura del manifest dal
tar, salute/versione, operazioni senza accesso rifiutate (nessuna richiesta scritta), password errata e
limitazione (401×5 → 429), cookie, caricamento (nome con `../`, nome ≠ manifest, file non tar → 400),
richiesta all'agente (solo `kind`/`target` validati; tentativo di iniezione rifiutato), operazione già in
corso (409), sessione dopo il riavvio e token non in chiaro su disco.

**`scripts/test-ubuntu-docker.sh` (24/24)** — container **ubuntu:24.04** con systemd (Docker su macOS,
arm64; nessun server reale toccato):
installazione, servizi attivi e abilitati, backend come utente non privilegiato e solo su 127.0.0.1,
Nginx (pagina, `application/wasm`, API tramite proxy), permessi dei file, CLI, reinstallazione rifiutata,
accesso via Nginx, caricamento di due pacchetti in ordine sparso, **aggiornamento sequenziale
1.0.0 → 1.0.1 → 1.0.2** dall'API, 2 backup con configurazione e sito Nginx, **pacchetto difettoso
1.0.3** (il backend non parte) → errore segnalato e **ripristino automatico della 1.0.2**, **rollback
manuale** alla 1.0.1, aggiornamento da riga di comando, registro, **riavvio del container** con servizi
ripartiti da soli.

**Browser (Chrome) sull'app servita dal container**: importazione ed elaborazione di un modello
(worker + WASM via Nginx), finestra Informazioni (versioni, avviso di versione diversa), accesso,
caricamento del pacchetto 1.0.3 dall'interfaccia, aggiornamento con avanzamento fino a "Aggiornato
alla versione 1.0.3", sessione mantenuta, modello aperto intatto. Nessun errore in console.

## Problemi trovati e risolti
- Sessione amministratore persa a ogni riavvio del backend (quindi dopo ogni aggiornamento) → sessioni
  persistenti (hash) in `/var/lib/vibecut/auth/` (prima prova: cartella non scrivibile dall'utente del servizio).
- Dopo un aggiornamento fallito il riferimento alla "versione precedente" puntava alla versione in uso,
  quindi il rollback manuale non tornava indietro → il riferimento si aggiorna solo a passo riuscito; la
  release difettosa viene rimossa.
- Catena di aggiornamento mancante restituiva 500 → 400 con messaggio.

## Limitazioni (dichiarate)
- Verificato su **Ubuntu 24.04 in container Docker** (arm64), non su una macchina/VM Ubuntu reale né su
  amd64; Ubuntu 22.04 non verificato (richiede Node ≥ 18 installato a parte).
- L'accesso dall'esterno tramite il **reverse proxy/tunnel esistente non è stato provato** (non
  disponibile qui): verificati solo l'inoltro di `X-Forwarded-*` e i percorsi relativi.
- HTTPS va fornito dal proxy esistente: Nginx di VibeCut ascolta in HTTP.
- I pacchetti non sono firmati: l'integrità è garantita dal caricamento autenticato e dal file
  `.sha256` (da confrontare a mano). Un pacchetto con `install.sh` modificato non viene eseguito
  dall'agente (usa solo app/server/deploy), ma il contenuto di `server/` viene eseguito: caricare solo
  pacchetti prodotti con `npm run release`.
- I progetti degli utenti sono nei browser: non fanno parte dei backup del server.
