# CLAUDE.md – VibeCut

## Progetto
Web app (React + TS + Three.js) per preparare modelli 3D alla stampa. Elaborazione geometrica SOLO nel
browser (Web Worker + WASM); il server (Ubuntu, Nginx + backend Node senza dipendenze) serve i file
statici e gestisce versione/aggiornamenti. I modelli non vanno MAI inviati al server.
Stato: **versione 1.12.1, Fasi 0–10 completate** + aggiornamenti da GitHub (rapporti in `docs/PHASE-*-REPORT.md`,
novità per versione in `CHANGELOG.md`). Dalla 1.9.0 taglio a stampo, dalla 1.12.0 modalità Anello. Nuove funzionalità
solo su richiesta dell'utente.

## Regole di lavoro
- Lingua: italiano (codice e identificatori in inglese, commenti in italiano).
- Non avviare mai `npm run dev`: lo gestisce l'utente. `vite preview` temporaneo solo con permesso
  esplicito, chiesto ogni volta; spegnerlo e pulire `dist/` dai file di test al termine.
  Provare su `http://vibecut-test.localhost:4173/`, non su `localhost`: importare un modello sovrascrive dopo 2,5 s
  il salvataggio automatico dell'utente (IndexedDB è separato per indirizzo).
- Non dichiarare funzionante ciò che non è verificato. Prima di chiudere: `npm test` (typecheck +
  test motore + test import) e verifica nel browser se si tocca l'interfaccia.
- Non introdurre dipendenze senza verificarne la licenza (MeshLib escluso: non commerciale).
- Non modificare il motore di taglio validato (`src/engine/` file della Fase 0) senza necessità documentata
  (modifiche della Fase 5 documentate in `docs/GEOMETRY-ENGINE.md`).
- Rilasci: modifiche in `CHANGELOG.md` sotto "## [Non rilasciato]", commit, poi `npm run release -- patch|minor|major --publish`
  (tag + Release GitHub: le installazioni ≥ 1.1.0 la notificano). Pubblicare solo su richiesta dell'utente.
  Mai caricare pacchetti su server reali senza ordine esplicito. Verifica installazione: `scripts/test-ubuntu-docker.sh`.
- `docs/TECHNICAL-DOCS.md` ha DUE changelog: documentazione (in alto) e applicazione (in fondo).
- Proporre commit a fine feature, ma eseguirli solo su richiesta.

## Architettura (dettagli in docs/TECHNICAL-DOCS.md e docs/VIEWER.md)
- `src/app/` UI React: store (`sceneStore`: documento + cronologia + progetto), servizi (`modelService`,
  `projectService`), registro strumenti, componenti (finestre Esporta, Progetti, Informazioni).
- `src/viewer/` `SceneViewer` (Three.js) + `AxesGizmo`. Nessun calcolo O(n) sul thread UI.
- `src/model/ingest.ts` saldatura + BVH + buffer (worker e test usano la stessa funzione).
- `src/engine/` motore puro TS (worker e Node); `engine/io/` importatori STL/OBJ/3MF.
- `src/model/` (nel worker): `GeometryStore` (versioni immutabili per `geometryId`), registro operazioni
  (`registerOperation`: repair, planeCut, surfaceCut, moldCut, connectors, export, paint, project*), `projectDb` (IndexedDB).
- `src/path/` percorsi sulla superficie (`pathOps`, `pathShapes`, `limbRing` = anello attorno a un arto, `surfaceQuery`).
- `src/worker/` protocollo `import`/`fetch`/`analyze`/`op`/`retain`/`cut`.
- `server/` backend (`index.mjs`) e agente di aggiornamento root (`updater.mjs`); `deploy/` install.sh, systemd, Nginx.
- `src/prototype/` prototipo Fase 0 su `/prototype.html` (banco di prova del taglio).
- Nuovi strumenti: `registerTool()` in `src/app/tools/`, agganci del viewer `overlay` e `getComponentObjects(id)`;
  `PathTool` lavora con qualunque viewer che implementi `PathHost`.

## Invarianti da non rompere
- `faceIndex` / indici triangolo = indice **riordinato** da three-mesh-bvh in `ingestObject`; il worker
  usa quell'indice come mesh di lavoro. Per costruire un altro BVH sulla stessa mesh usare `indirect: true`.
- `DynamicMesh` fa solo split: la superficie originale non cambia.
- Le due parti del taglio condividono i vertici del cap; il cap della parte A contiene loop[1]→loop[0].
- Con `MeshBVH({indirect:true})` gli indici in `bvhcast` sono già risolti.
- Manifold-3D accetta mesh auto-intersecanti: serve il controllo BVH.
- La coerenza dei volumi è solo algebrica: il contenimento del cap è la verifica geometrica.
- 3MF: trasformazioni speculari invertono l'ordine dei vertici; unità convertite in mm.
- Selettori `useScene` senza oggetti nuovi (loop di `useSyncExternalStore`).
- `faceColors` segue l'indice di lavoro (riordinato dal BVH): colori in ordine originale → `prepareGeometry(..., { faceColors })`;
  geometrie derivate → `store.create(mesh, label, { from: [src] })`; la pittura usa `store.derivePaint` (stessa mesh, `meshId`).
- Le geometrie salvate nei progetti conservano le radici BVH: non ricostruire il BVH al ripristino
  (cambierebbe l'ordine dei triangoli e invaliderebbe gli indici di faccia salvati).
- Taglio a stampo (`moldCut`) = contorno estruso lungo una direzione: solo per zone viste di fronte. Un anello attorno a un
  arto (`SurfacePathEditor.fromRing`) si taglia sempre con `surfaceCut` (Incisione), altrimenti lo stampo attraversa il corpo.
- Niente `crypto.randomUUID`/OPFS: l'app deve funzionare via HTTP nella rete locale (contesto non sicuro).
- Il backend web non esegue comandi: scrive solo richieste JSON per l'agente (`updater.mjs`).

## Comandi
`npm test` (typecheck + tutte le suite) · `npm run test:<model|repair|planecut|surfacecut|moldcut|connectors|components|export|project|paint|server|engine|io>` ·
`npm run gen-models[:xl]` · `npm run build` · `npm run release -- [patch|minor|major|--first]` ·
`bash scripts/test-ubuntu-docker.sh [pacchetto] [--keep]` · `bash scripts/test-github-update-docker.sh <partenza> <nuovo> [--ui]`
