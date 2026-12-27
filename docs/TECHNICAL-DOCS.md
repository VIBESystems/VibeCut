# VibeCut – Documentazione tecnica

## Changelog della documentazione

| Data | Versione | Modifica |
|---|---|---|
| 2026-12-27 | 1.12.1 | `SurfacePathEditor.fromRing` (conservato da modifiche, annulla/ripeti e `SavedPath.ring`): in `surfaceCutTool.tsx` il metodo effettivo `method` è `incise` per un anello, qualunque sia `chosenMethod` (lo stampo lo estrudeva lungo l'asse attraverso il busto). Test `test:surfacecut`: braccio intero con fondo piatto, `fromRing`. |
| 2026-12-27 | 1.12.0 | Modalità Anello (`EditMode 'ring'`): `src/path/limbRing.ts` (`limbRingsAt`: piano per il clic, asse a ≤ 25° dal piano dello schermo, sezione chiusa più corta che circonda il centro della parte sotto il clic lungo la vista, perimetro ≥ 2·spessore, solido oltre il piano da entrambe le parti; fino a 3 orientamenti distinti > 35°; `shiftRing` sposta il piano lungo l'asse) su `SurfaceQuery.planeSection` (sezione piana con BVH entro una sfera, anelli chiusi concatenati per spigolo). `SurfacePathEditor`: `ringCount`/`nextRing`/`shiftRingBy`; lo strumento ritenta il taglio di un anello spostandolo di ±1…3 spigoli medi (`ModelService.surfaceCut(…, quiet)`, `runOperation` con `quiet`, `notifyError`). Motore di taglio invariato. Test `test:surfacecut`: anello automatico sul braccio che pende e su quello alzato. |
| 2026-12-26 | 1.11.6 | `cutEngine.ts`: `createCrossingTester` nella scelta della superficie di taglio (attraversamenti di tutti i triangoli del cap, rigenerazione con `forbiddenChord` per le corde del contorno che attraversano, ripiego identico alla versione precedente); motivazione e misure in `GEOMETRY-ENGINE.md` "1.11.6". Test `test:surfacecut`: anelli vicino alla spalla. |
| 2026-12-26 | 1.11.5 | `densifyPath(…, 'segment')`: se i due punti hanno `eye` diversi (distanza > 5% di quella occhio–punto: modello girato tra i due clic) il tratto non usa né `eye` né `view` ma la sezione piana con le normali medie (`chordNormal`), come nella 1.10.1. Test `test:surfacecut`: anello attorno al braccio da due viste. |
| 2026-12-26 | 1.11.4 | `moldCut`: gusci di `modello ∩ stampo` che non toccano il contorno (vertici del contorno a distanza > max(1e-3, rEq·1e-3) dalla loro superficie, `touchCount`/`pointTriangleDistance`) tolti dal pezzo e riuniti alla parte principale (`add`), con avviso; schegge < 1e-6 del volume scartate. `SurfacePathEditor.drawView()` richiede |area vettoriale (Newell) · vista| ≥ 0.5·|area|, altrimenti piano medio. Test `test:moldcut`: due cubi, fianco del busto attraverso il braccio. |
| 2026-12-26 | 1.11.3 | `ViewPoint.eye` (posizione della camera nello spazio locale al clic, `SurfacePathEditor.eyeLocal()`): in `densifyPath(…, 'segment')` il punto medio del tratto è il primo incontro del raggio occhio→corda (`eyeHit`; se lontano dal tratto si riparte appena prima della corda, poi punto più vicino) → il tratto giace nel piano (occhio, a, b), dritto sullo schermo. Senza `eye` resta `frontHit`, ora con portata metà corda + 2 spigoli. |
| 2026-12-26 | 1.11.2 | `SurfacePathEditor.drawView()`: media delle `view` dei punti di controllo (null se manca o se le viste divergono, coseno medio < 0.85); `contourNormal()` la usa prima del piano medio (PCA) → direzione automatica dello stampo e di *Adatta al bordo* = vista del disegno (il piano medio su superfici curve tagliava oltre il contorno). |
| 2026-12-15 | 1.11.1 | `densifyPath(…, 'segment')`: i punti scelti a mano portano `view` (direzione verso l'osservatore al clic, `ViewPoint` in `pathOps.ts`): il tratto è la sezione col piano che contiene la vista, preso sulla superficie visibile (`frontHit`); senza `view` (Leviga, Ricampiona, percorsi vecchi) restano le normali medie. |
| 2026-12-15 | 1.11.0 | Incastri `shape: 'lkey'` (`LKEY_ARM`, `lkeyRing`, loft esatto per tratto; dettagli in `GEOMETRY-ENGINE.md`); perno dalla bozza del taglio a stampo (`src/app/tools/moldPins.ts`: `PinChoice`, `pinParams`, `pinPlacements`; `applyConnectors` dopo `moldCut`); anteprima dello stampo solo con `showMold` o durante B / N, zone in coda come contorno; test `test:connectors` (perno a L) e `test:moldcut` (perno dalla bozza). |
| 2026-12-15 | 1.10.1 | `densifyPath(…, 'segment')`: ogni tratto proiettato lungo una direzione fissa (normali medie agli estremi, perpendicolare al tratto) → sezione piana tra i punti, usata da `SurfacePathEditor` per i percorsi liberi (i test del motore usano ancora il punto più vicino); `SurfacePathEditor` conserva il percorso dopo `detach`/deselezione (`lastComponentId`); impostazioni dello stampo conservate tra strumenti (`kept` in `surfaceCutTool.tsx`). |
| 2026-12-15 | 1.10.0 | Taglio a stampo: `edgeBevel` / `buildEdgeGroove` / `removedByEdge`, `buildMoldPreview` (anteprima senza parte esterna), `effectiveBevels`, `MoldFrame.hs`, `inset` con offset negativo (dettagli in `GEOMETRY-ENGINE.md`, 1.10.0); regolazione degli smussi col mouse (tasti B / N) in `surfaceCutTool.tsx`. |
| 2026-12-14 | 1.9.1 | Taglio a stampo: zone (`Zone` in `surfaceCutTool.tsx`, modificabili con `SurfacePathEditor.load`, legate a `geometryId`); punti e maniglie del percorso come `Points` a dimensione fissa in pixel; `ErrorBoundary` attorno al pannello degli strumenti; nessun `return` prima delle funzioni usate dagli effetti di pulizia. |
| 2026-12-13 | 1.9.0 | Taglio a stampo: nuovo modulo `src/engine/moldCut.ts` (prisma/loft del contorno lungo la direzione di vista, booleane Manifold, linea aperta) e operazione `moldCut` (`src/model/moldCutOps.ts`, `more` = altri contorni chiusi in sequenza, `cutFaces`/`pieceCount`), `ModelService.moldCut(..., more)`, bozza con `previewOperation` (overlay `moldDraft`, coda `moldQueue`); incastri: `duplicate()` e spostamento con clic (`moveIdx`); `snapToRim`, `rotateShape`, `autoPointCount` in `pathShapes.ts`; `SurfacePathEditor.snapToRim/rotateShape/setShapeCount/contourNormal`; `ModelService.setPrintHeight/explode/collapse` (`meta.explodeOffset`); riparazione `simplify` (dipendenza **meshoptimizer** 1.3.0, MIT); incastri `shape: 'dkey'` (`DKEY_CUT`); `GEOMETRY-ENGINE.md` (1.9.0); manuale cap. 4, 5, 7, 8; test `test:moldcut`. |
| 2026-12-12 | 1.8.0 | Contorno liscio: `smoothContour` / `CONTOUR_LEVELS` in `src/path/pathShapes.ts` (Fourier sulla curva nel piano + proiezione lungo la normale), `densifyPath(..., along)`; `SurfacePathEditor.projDir` (anche nella cronologia locale), `smoothContour()`, `autoSmooth` alla chiusura; pulsante, intensità e opzione nello strumento; `GEOMETRY-ENGINE.md` §4; manuale cap. 7. |
| 2026-12-12 | 1.7.0 | Taglio lungo la superficie: fondo piatto (`capSurface` opzione `flat`, `CutOptions.flatCap`, `report.flatCap`, richiesta `surfaceCut.flatBottom`, nuovo tentativo con la membrana se le verifiche falliscono), documentato in `GEOMETRY-ENGINE.md` (1.7.0); casella nello strumento; manuale cap. 7. |
| 2026-12-12 | 1.6.1 | Incastri: etichette A/B (`partLabel` in `connectorTool.tsx`) fuori dalla bounding box della parte, dal lato opposto al partner, con linea guida; distanza in pixel e ancoraggio dello sprite (`center`) aggiornati in `onBeforeRender` della linea; manuale cap. 8. |
| 2026-12-11 | 1.6.0 | Incastri: `shape: 'extension'` (`ConnectorParams.profile` / `profileZ` / `inset`, `extensionSolid` = estrusione Manifold `CrossSection` con `offset` per rientro e gioco, perno ∩ modello originale; `extensionProfile()` ricava contorni e quote dalla faccia di taglio), anteprima `extensionGeometry`; coppia collegata riconosciuta senza controllo "sulla superficie" (`sharedFaces`); `pathShapes.moveShape` / `planarDistance` e maniglie centro/bordo in `SurfacePathEditor`; manuale cap. 7, 8 e 13. |
| 2026-12-11 | 1.5.0 | Percorsi a forma (`src/path/pathShapes.ts`: `circleAt`, `fitShape`, `shapePath`), modalità Cerchio e forma modificabile in `SurfacePathEditor`; motore: membrana affondata (`capSurface` opzione `sag`, candidati in `cutEngine`) e contatti sul contorno (`findSelfIntersections` predicato `contact`), documentati in `GEOMETRY-ENGINE.md` (1.5.0); manuale cap. 7 e 13. |
| 2026-12-11 | 1.4.2 | Incastri: al cambio di tipo `removeConnectors` sulla coppia e nuova disposizione al primo `viewRev` successivo (BVH delle geometrie di partenza); anteprima e maniglie tolte dalla parte con la sede. |
| 2026-12-11 | 1.4.1 | Incastri: "maschio su B / femmina su A" solo nell'interfaccia (ruoli P/S in `connectorTool.tsx`, motore invariato: la parte P è la A del motore); ruolo riconosciuto da `meta.connectors.role`; `applyConnectors` sceglie le geometrie di partenza secondo il ruolo precedente. |
| 2026-12-09 | 1.4.0 | Incastri: `ConnectorParams.taper` / `taperStart` (facoltativi, assenti = 0) e `taperScale()` in `engine/connectors.ts`; `profileSolid` costruisce il profilo a tratti (smussi + rastremazione); anteprima con lo stesso profilo (`profileGeometry`), etichette A/B (sprite) e maniglie di larghezza trascinabili (`pointerHandler`, `setToolMouse` solo sopra una maniglia) in `app/tools/connectorTool.tsx`; manuale cap. 8. |
| 2026-12-07 | 1.3.0 | Taglio planare limitato: `PlaneRegion` (centro + semiassi, coordinate (a, b) invarianti per trasformazioni affini) in `engine/planeCut.ts`; split + decompose, poi riunione con `Manifold.add` dei pezzi separati da sezioni fuori zona (union-find, corrispondenza delle facce di taglio per punto interno); facce di taglio con `side` per pezzo; `worldRegionToLocal`/`planeBasis` in `model/planeMath.ts`; manuale cap. 6. |
| 2026-12-07 | 1.2.2 | Incastri: verifica d'ingombro rapida (`app/tools/connectorFit.ts`, parità dei raggi sui BVH di A e B) usata da `autoLayout({ fits })` e per segnalare le posizioni manuali; manuale cap. 8 e 13. |
| 2026-12-07 | 1.2.1 | Import 3MF: suddivisione dei triangoli dipinti in parte solo con `splitPartialPaint` (predefinito: colore prevalente, geometria invariata); opzione nel pannello Importazione; manuale cap. 9 e 13. |
| 2026-12-05 | 1.2.0 | Colori per triangolo (`engine/paint/`, `model/paintOps.ts`, `paintTransfer.ts`), mesh condivise tra versioni (`meshId`), payload del worker con `mesh`/`paint`, formato IndexedDB con voci `mesh:<id>`, strumento Colora; incastri: `autoLayout`, parte compagna automatica; manuale (cap. 8, 9, 13). |
| 2026-12-05 | 1.1.0 | Aggiornamenti da GitHub Releases (`server/github.mjs`), endpoint `/api/updates/remote*`, `release --publish`, `test-github-update-docker.sh`; INSTALL e manuale aggiornati. |
| 2026-12-05 | 1.0.1 | Aggiunto `docs/MANUALE-UTENTE.md` (manuale d'uso), mostrato anche nell'app dalla guida in linea (`GuideDialog`). |
| 2026-12-05 | 1.0.0 | Fasi 2–10: architettura a versioni di geometria e operazioni, protocollo worker aggiornato, struttura del codice, progetti (IndexedDB), backend e deploy su Ubuntu, tutti i comandi di test; aggiunti `INSTALL.md`, `PHASE-2…10-REPORT.md`, `CHANGELOG.md`; `GEOMETRY-ENGINE.md` aggiornato con le modifiche della Fase 5. |
| 2026-12-04 | 0.1.0 | Fase 1: struttura applicazione, viewer, import STL/OBJ/3MF, protocollo worker multi-modello, nuovi comandi e test; aggiunti `docs/VIEWER.md` e `docs/PHASE-1-REPORT.md`. |
| 2026-12-04 | 0.0.1 | Prima stesura (Fase 0): architettura, moduli, protocollo worker, test. |

---

## 1. Panoramica

VibeCut è una web application per la preparazione di modelli 3D alla stampa. Tutta l'elaborazione
geometrica avviene **nel browser dell'utente** (Web Worker + WebAssembly): i modelli non vengono mai
inviati al server. Il server (Ubuntu) distribuisce i file statici tramite Nginx e offre un piccolo
backend di servizio (versione, aggiornamenti); i progetti sono salvati nel browser (IndexedDB).

Stato: **versione 1.0.0, Fasi 0–10 completate** (rapporti in `docs/PHASE-*-REPORT.md`).

## 2. Stack

| Componente | Libreria | Licenza | Uso |
|---|---|---|---|
| UI | React 19 + TypeScript 7 | MIT / Apache-2.0 | app |
| Build | Vite 8 | MIT | sviluppo |
| Rendering | Three.js 0.187 | MIT | app |
| Query spaziali | three-mesh-bvh 0.10 | MIT | app + worker |
| Booleane, validazione, rimesh | manifold-3d 3.5.5 (WASM) | Apache-2.0 | worker |
| Triangolazione 2D | earcut 3.2 | ISC | worker |
| ZIP (3MF, esportazioni multiple) | fflate 0.8 | MIT | worker |
| Riferimento 3MF nei test | @3mfconsortium/lib3mf 2.5 (WASM) | BSD-2-Clause | **solo test** |
| IndexedDB in Node | fake-indexeddb 6 | Apache-2.0 | **solo test** |
| Backend | solo moduli standard di Node ≥ 18 | — | server |

MeshLib è escluso (licenza non commerciale). Nessuna dipendenza npm sul server.

## 3. Struttura del codice

```
index.html / prototype.html      applicazione / prototipo della Fase 0
src/
  app/
    App.tsx                      layout, servizi, scorciatoie, finestre (Nuovo, Esporta, Progetti, Informazioni, recupero)
    AppContext.tsx               servizi condivisi
    store/sceneStore.ts          documento (componenti, gruppi, extras), cronologia (≤100 stati), selezione, progetto
    services/modelService.ts     worker ↔ viewer ↔ store: importazione, analisi, operazioni, componenti, esportazione
    services/projectService.ts   progetti locali, salvataggio automatico, recupero (Fase 9)
    tools/                       registro strumenti + Seleziona, Trasforma, Riparazione, Taglio planare,
                                 Taglio lungo la superficie (surfacePathEditor), Incastri, Colora (paintTool)
    components/                  TopBar, ToolPanel (+ Cronologia), ComponentsPanel, StatusBar,
                                 ExportDialog, ProjectsDialog, AboutDialog, GuideDialog, NumberField, icons
  viewer/                        SceneViewer (cache GPU per geometria, gizmo, sezioni, overlay), AxesGizmo, sectionContour
  model/                         (eseguito nel worker)
    geometryStore.ts             versioni di geometria immutabili (id), prepareGeometry / restoreGeometry
    operations.ts                registro delle operazioni (`registerOperation`, `OperationRegistry`)
    repairOps, cutOps, surfaceCutOps, connectorOps, exportOps, projectOps, paintOps  operazioni
    paintTransfer.ts             colori per triangolo trasferiti alle geometrie derivate (punto più vicino + normale)
    projectDb.ts                 archivio IndexedDB dei progetti
    ingest.ts, analysis.ts, planeMath.ts
  engine/                        motore puro TS (worker e Node) – vedi GEOMETRY-ENGINE.md
    io/                          importatori STL/OBJ/3MF, esportatori STL/OBJ/3MF
    paint/                       codifica della pittura degli slicer (paintCodec), suddivisione dei triangoli
                                 dipinti in parte (refine), riempimento, vicini, unione dei filamenti (faceColors)
    repair/                      diagnosi e riparazione
  worker/                        protocol.ts, geometryWorker.ts, client.ts
  path/, prototype/, testing/    strumento percorso, prototipo Fase 0, modelli procedurali
server/
  index.mjs                      backend: /api/health, /api/version, /api/auth/*, /api/updates/*
  updater.mjs                    agente di aggiornamento (root) e CLI
  github.mjs                     controllo delle Release GitHub, download verificato (SHA-256 + manifest)
deploy/                          install.sh, unità systemd, template Nginx, env di esempio, logrotate, CLI
scripts/                         test (run-*-tests), release.mjs, test-ubuntu-docker.sh, generatori di modelli
```

Livelli: **UI** (`app/`, `viewer/`) → **servizi** → **worker** (`model/`) → **motore** (`engine/`). La UI
non importa il motore per calcoli O(n): passa sempre dal worker.

## 4. Modello dei dati

- **Geometrie** (worker): versioni immutabili identificate da `geometryId` (`g-<sessione>-<n>`, senza
  `crypto.randomUUID`, non disponibile via HTTP). Ogni operazione crea nuove versioni; le originali
  restano intatte. Indice = indice riordinato dal BVH (invariante).
- **Colori per triangolo** (1.2.0): `GeometryRecord.faceColors` (Uint8Array, un byte per triangolo
  nell'ordine dell'indice di lavoro; 0 = filamento base, k = filamento k). La pittura crea una versione con
  `meshId` della sorgente e gli stessi buffer (`store.derivePaint`). Colori in ingresso nell'ordine originale
  vengono riallineati al riordino del BVH (`matchTriangleOrder`); le operazioni geometriche li trasferiscono
  per vicinanza (`store.create(mesh, label, { from: [src] })`, tolleranza 1e-4 × diagonale, 0,02 per il
  rimesh), scala/trasformazioni li copiano (`{ faceColors }`). Il viewer disegna i triangoli dipinti con una
  mesh sovrapposta (indice per colore + gruppi, materiali per filamento) sopra la mesh di base.
- **Filamenti**: `SceneDoc.filaments[]` ({color, name}; posizione = numero dello slicer, max 32);
  `ComponentDoc.filament` = filamento base (con un filamento, `color` = colore del filamento).
- **Documento** (UI): `SceneDoc {components, groups, extras}`; ogni `ComponentDoc` riferisce una
  geometria per id e ha nome, colore, materiale, visibilità, trasformazione (+ originale), gruppo,
  `meta` (facce di taglio, incastri, ruolo). Stati immutabili: annulla/ripeti e cronologia spostano un
  cursore; le geometrie condivise tra stati non sono duplicate.
- **Raccolta delle geometrie**: dopo ogni modifica il worker trattiene (`retain`) solo le geometrie
  referenziate dalla cronologia (comprese quelle di partenza degli incastri).
- **Progetti** (IndexedDB, store `geometries` + `projects`): ogni geometria scritta una volta e
  condivisa; dalla 1.2.0 la mesh è una voce a parte (`mesh:<meshId>`: posizioni, indice, radici BVH) e la
  versione contiene solo etichetta, `meshKey` e `faceColors` (le voci 1.0/1.1 con la mesh inclusa restano
  leggibili); `ProjectRecord.geometryIds` elenca anche le chiavi `mesh:` per la pulizia; radici BVH salvate (il ripristino non riordina i triangoli); cronologia completa salvata
  come unico valore (riferimenti condivisi conservati). Salvataggio automatico `__autosave__`.

## 5. Protocollo del worker (`src/worker/protocol.ts`)

| Richiesta | Risposta |
|---|---|
| `import {buffer, fileName, unitScale, filaments, splitPartialPaint?}` | `imported {format, objects[], filaments, ms, memory}` (filamenti del progetto dopo l'unione) |
| `fetch {geometryId, known?}` | `fetched {geometry}` (buffer per il viewer) |
| `analyze {geometryId, selfIntersections}` | `analyzed {analysis}` |
| `op {op, known?}` | `opDone {geometries[], data, ms, memory}` |
| `retain {keep[]}` | `retained {released[], memory}` |
| `cut {geometryId, path, …}` | `cutDone {parts[], loop, report, ms}` (prototipo) |

Operazioni (`op.type`): `scale`, `bakeTransform`, `repair`, `planeCut`, `surfaceCut`, `connectors`,
`export`, `paint` (`faces` / `fill` / `replace` / `clear`), `projectSave`, `projectLoad`, `projectList`,
`projectRename`, `projectDelete`, `projectStorage`.

`GeometryPayload {geometryId, label, meshId, mesh, paint, stats}`: `mesh` è null se il thread principale
possiede già la mesh `meshId` (elenco `known` inviato con `fetch`/`op`); `paint` = indice dei triangoli
dipinti ordinati per colore + gruppi.

Pittura nel 3MF: stringa esadecimale per triangolo (`paint_color`, `slic3rpe:mmu_segmentation`), albero
di suddivisione con stati = estrusore (`engine/paint/paintCodec.ts`, riferimento TriangleSelector di
PrusaSlicer/Bambu Studio). In esportazione VibeCut scrive solo triangoli interi (`"4"` = 1, `"8"` = 2,
`"0C"` = 3, `"1C"` = 4 …) più `pid/p1` verso un materiale per filamento.
Ogni richiesta può emettere `progress {stage}`; gli errori arrivano come `error {code?, message, where?}`
con testo comprensibile per l'utente.

## 6. Backend e deploy

Vedi `docs/INSTALL.md`. In sintesi: Nginx serve `/opt/vibecut/current/app` e inoltra `/api/` al backend
(`127.0.0.1:8787`, utente `vibecut`, systemd). Il backend non esegue comandi: per gli aggiornamenti
scrive una richiesta JSON che `vibecut-updater.path` passa all'agente root (`server/updater.mjs`), il
quale applica pacchetti sequenziali con backup, cambio atomico del link `current`, controllo di salute
e ripristino automatico. Sessioni amministratore: token in cookie HttpOnly/SameSite=Strict, salvati sul
server solo come hash SHA-256; password con scrypt; 5 tentativi al minuto per IP.

Aggiornamenti da GitHub (dalla 1.1.0): `server/github.mjs` interroga `GET /repos/{repo}/releases` ogni
`VIBECUT_UPDATE_CHECK_HOURS` ore e considera le Release non bozza con tag `vX.Y.Z` e allegati
`vibecut-X.Y.Z.tar.gz` + `.sha256`. Endpoint: `GET /api/updates/remote` (pubblico: `available`, `latest`;
con sessione amministratore anche note e dimensioni), `POST /api/updates/remote/check`,
`POST /api/updates/remote/install {version}` (download della catena in `updates/incoming`, verifica
SHA-256 e manifest, poi la stessa richiesta `apply` all'agente). `/api/updates/status` riporta anche il
download e l'attesa della presa in carico (l'agente scrive in `status.json` l'id della richiesta).
L'unità `vibecut.service` ha `StartLimitBurst=30` e l'agente esegue `reset-failed` prima di ogni riavvio,
perché una sequenza di aggiornamenti riavvia il servizio più volte in pochi secondi.

## 7. Convenzioni

- Unità: millimetri (3MF convertito dalla sua unità; STL/OBJ secondo l'unità scelta all'import). Z in alto.
- Mesh: triangoli CCW visti dall'esterno.
- Selettori di `useScene`: valori primitivi o riferimenti già presenti nello stato (mai oggetti nuovi).
- Percorsi dell'app relativi (`base: './'`): funziona anche sotto un sottopercorso del reverse proxy.
- Versione: `package.json` (SemVer), iniettata come `__APP_VERSION__`; `CHANGELOG.md` per i pacchetti.

## 8. Comandi

| Comando | Descrizione |
|---|---|
| `npm install` | dipendenze |
| `npm run gen-models[:xl]` | modelli di test in `public/models/` |
| `npm test` | typecheck + tutte le suite (sotto) |
| `npm run test:model` / `test:repair` / `test:planecut` / `test:surfacecut` / `test:connectors` / `test:components` / `test:export` / `test:project` / `test:paint` / `test:server` / `test:engine` / `test:io` | suite delle Fasi 2–10, colori per lo slicer (1.2.0), motore Fase 0, importazione |
| `bash scripts/test-ubuntu-docker.sh [pacchetto] [--keep]` | installazione e aggiornamenti in Ubuntu 24.04 (Docker + systemd) |
| `npm run release -- [patch\|minor\|major] [--first] [--publish]` | pacchetto `release/vibecut-X.Y.Z.tar.gz`; con `--publish` anche tag e Release GitHub |
| `bash scripts/test-github-update-docker.sh <partenza> <nuovo> [--ui]` | aggiornamenti da GitHub in Ubuntu 24.04 (Docker) con Release simulate e controllo del GitHub reale |
| `npm run build` | build statica in `dist/` |
| `npm run dev` | server di sviluppo (avviato dall'utente) |

`test:components` richiede `test-output/bambu/proj.3mf` creato con Bambu Studio (vedi PHASE-7-REPORT).

---

## Changelog dell'applicazione

### 1.12.1 – 2026-12-27
- Corretto: un anello viene sempre tagliato con l'Incisione (con lo Stampo, predefinito, il taglio attraversava il corpo invece di staccare l'arto).

### 1.12.0 – 2026-12-26
- Aggiunto: modalità Anello nel taglio lungo la superficie (anello automatico attorno a un arto, anche all'attaccatura della spalla; Altro orientamento; nuovi tentativi con l'anello spostato di poco).

### 1.11.6 – 2026-12-26
- Corretto: incisione attorno a un braccio vicino alla spalla rifiutata per un attraversamento della superficie di taglio nell'angolo concavo.

### 1.11.5 – 2026-12-26
- Corretto: incisione attorno a un braccio disegnata da più viste rifiutata (tratti tra viste diverse che tornavano indietro).

### 1.11.4 – 2026-12-26
- Corretto: taglio a stampo che bucava altre parti del modello attraversate dallo stampo (es. il braccio opposto); anello attorno a un arto di nuovo tagliato lungo il suo asse.

### 1.11.3 – 2026-12-26
- Corretto: in Disegna la linea tra due clic segue esattamente la superficie visibile sotto la linea dritta sullo schermo (prima poteva infilarsi nelle pieghe o saltare su un'altra parte del modello).

### 1.11.2 – 2026-12-26
- Corretto: taglio a stampo di un contorno disegnato a mano esteso oltre la zona scelta (direzione automatica = vista del disegno).

### 1.11.1 – 2026-12-15
- Corretto: in Disegna il tratto tra due punti resta dritto come visto al momento del clic (prima piegava seguendo i triangoli guardando di sbieco).

### 1.11.0 – 2026-12-15
- Aggiunto: scelta nella bozza del taglio a stampo tra pezzo libero e perno tondo / a D / a L, creato all'approvazione; perno a L negli Incastri.
- Modificato: stampo arancione nascosto di serie (visibile durante B / N o con la casella).

### 1.10.1 – 2026-12-15
- Modificato: tratti tra i punti dritti sulla superficie (non più frastagliati); contorno liscio automatico spento di serie; niente anteprima arancione mentre si disegna.
- Corretto: percorso e impostazioni persi passando a un altro strumento (es. Incastri).

### 1.10.0 – 2026-12-15
- Aggiunto: smusso del bordo visibile nel taglio a stampo; smussi regolabili col mouse (B / N) con anteprima in tempo reale.
- Modificato: l'anteprima dello stampo non sporge più dal modello.

### 1.9.1 – 2026-12-14
- Modificato: zone da tagliare in cima al pannello del taglio a stampo (elenco, Modifica / Elimina, bozza); punti e maniglie del contorno a dimensione fissa sullo schermo; gizmo più piccolo.
- Corretto: app vuota cambiando strumento dopo aver aperto il taglio lungo la superficie senza un solo componente selezionato.

### 1.9.0 – 2026-12-13
- Aggiunto: taglio a stampo (contorno chiuso o linea aperta, profondità, svasatura, smusso, gioco, anteprima, più contorni in un passo, bozza con Approva), duplica/sposta incastri, Adatta al bordo, rotazione e numero di punti delle forme, altezza di stampa, vista esplosa generale, semplificazione (meshoptimizer), perno a D.

### 1.8.0 – 2026-12-12
- Aggiunto: contorno liscio per i percorsi disegnati a mano (non più seghettati sulle superfici bitorzolute).
- Modificato: cerchio ed ellisse proiettati visti di fronte anche tra un punto e l'altro.

### 1.7.0 – 2026-12-12
- Aggiunto: fondo piatto nel taglio lungo la superficie (retro piano per perni e prolungamenti).

### 1.6.1 – 2026-12-12
- Modificato: etichette A/B degli incastri fuori dai pezzi, collegate da una linea guida (non coprono più i pezzi piccoli).

### 1.6.0 – 2026-12-11
- Aggiunto: incastro "prolungamento del pezzo tagliato"; cerchio/ellisse spostabile e ridimensionabile con maniglie.
- Corretto: coppia di parti riconosciuta dopo un prolungamento; anteprime tolte al cambio di selezione; suggerimento per i tagli rifiutati su naso/musetto.

### 1.5.0 – 2026-12-11
- Aggiunto: taglio lungo la superficie con modalità Cerchio, ellisse regolabile e adattamento di un percorso a cerchio/ellisse.
- Corretto: tagli attorno a elementi in rilievo con solco (membrana affondata); contatti di pochi micron sul contorno non più scambiati per auto-intersezioni.

### 1.4.2 – 2026-12-11
- Corretto: al cambio del tipo d'incastro l'anteprima vecchia restava visibile e gli incastri già creati restavano nella geometria (ora eliminati in automatico, annullabile).

### 1.4.1 – 2026-12-11
- Aggiunto: opzione d'incastro *maschio su B / femmina su A*.
- Corretto: ricalcolo degli incastri esistenti dopo lo scambio dei ruoli.

### 1.4.0 – 2026-12-09
- Aggiunto: incastri con etichette A/B nella scena, perni rastremati verso la punta (sede con gioco costante), maniglie per allargare o restringere i perni trascinandole.

### 1.3.0 – 2026-12-07
- Aggiunto: taglio planare limitato a una zona del piano (larghezza × altezza): si tagliano solo i contorni della sezione dentro la zona, gli altri restano interi; anteprima rossa/grigia dei contorni.

### 1.2.2 – 2026-12-07
- Corretto: il posizionamento automatico degli incastri proponeva posizioni con la sede fuori dal pezzo (facce curve, parti sottili); ora ogni posizione è verificata in profondità prima di proporla.

### 1.2.1 – 2026-12-07
- Corretto: taglio lungo la superficie rifiutato sui 3MF colorati in Bambu Studio (triangoli minuscoli creati dalla suddivisione della pittura). Predefinito ora: colore prevalente per triangolo, geometria invariata; suddivisione facoltativa.

### 1.2.0 – 2026-12-05
- Strumento Colora: filamenti, riempimento fino agli spigoli, pennello, triangolo, gomma, filamento base.
- Importazione/esportazione dei colori per gli slicer (Bambu Studio, OrcaSlicer, PrusaSlicer; 3MF e OBJ), verificata con la CLI di Bambu Studio (slicing a 2 filamenti).
- Colori conservati da tagli, scala, riparazioni, incastri, cronologia e progetti; mesh condivise tra versioni dipinte.
- Incastri: parte compagna automatica, *Crea incastri →* dopo i tagli, numero automatico e allineamento (lato lungo, orizzontale, verticale).

### 1.1.0 – 2026-12-05
- Aggiornamenti da GitHub: notifica nella barra superiore, note di rilascio, *Scarica e installa* con verifica SHA-256 e installazione in sequenza; *Controlla ora*.
- `npm run release -- … --publish`.
- Corretto: una sequenza di aggiornamenti poteva far scattare il limite di riavvii di systemd (servizio fermo).

### 1.0.1 – 2026-12-05
- Guida in linea: il manuale d'uso è incluso nella build e si apre con il pulsante ? o F1.

### 1.0.0 – 2026-12-05 – Fasi 2–10
- Fase 2: geometrie a versioni immutabili, trasformazioni (gizmo e valori numerici), unità, annulla/ripeti.
- Fase 3: analisi (fori, non-manifold, orientamento, cavità, degeneri, auto-intersezioni) e riparazioni automatiche/manuali.
- Fase 4: taglio planare con anteprima della sezione e chiusura verificata.
- Fase 5: taglio lungo la superficie nell'applicazione (editor del percorso, percorsi salvati).
- Fase 6: incastri e connettori (cilindro, cono, rettangolo, poligono; maschio/femmina o perno separato) con verifiche di interferenza.
- Fase 7: componenti, gruppi, colori, materiali 3MF (anche colori Bambu Studio all'importazione).
- Fase 8: esportazione STL / OBJ+MTL / 3MF (selezione, file separati, appoggio sul piatto, verifica).
- Fase 9: progetti in IndexedDB, salvataggio automatico, recupero dopo chiusura, cronologia.
- Fase 10: backend di servizio, installazione su Ubuntu (systemd, Nginx), aggiornamenti versionati con backup e ripristino, finestra Informazioni e aggiornamenti.

### 0.1.0 – 2026-12-04 – Fase 1
- Nuova applicazione: barra superiore, pannello strumenti, pannello componenti/proprietà, barra di stato, layout responsivo.
- Viewer multi-componente, import STL/OBJ/3MF, analisi automatica nel worker, registro strumenti.
- Prototipo della Fase 0 spostato su `/prototype.html`.

### 0.0.1 – 2026-12-04 – Fase 0
- Visualizzatore STL, disegno sulla superficie, motore di taglio non planare con verifiche complete, elaborazione in Web Worker, suite di test headless.
