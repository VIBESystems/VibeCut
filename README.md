# VibeCut

Web application per preparare modelli 3D alla stampa: importazione, analisi e riparazione, tagli
planari e lungo la superficie, incastri, componenti e colori, esportazione per lo slicer, progetti.
**Tutta l'elaborazione avviene nel browser** (Web Worker + WebAssembly): i modelli non vengono mai
inviati al server.

**Versione 1.12.1** – Fasi 0–10 completate, aggiornamenti da GitHub, colori per lo slicer, taglio a stampo, anello automatico attorno agli arti. Novità di ogni versione in `CHANGELOG.md`. Rapporti per fase in `docs/PHASE-*-REPORT.md`.

## Funzionalità
- **Importazione** STL, OBJ, 3MF (componenti, trasformazioni, unità, materiali e colori; pittura multicolore di Bambu Studio, OrcaSlicer e PrusaSlicer); unità a scelta per STL/OBJ.
- **Visualizzatore**: rotazione/zoom/panoramica, viste, solido/wireframe, raggi X, assi, griglia, bounding box.
- **Geometria**: sposta/ruota/scala (gizmo o valori), appoggia sul piano, centra, conversione unità, duplica, posizione originale.
- **Analisi e riparazione**: fori, bordi aperti, non-manifold, normali invertite, cavità, facce degeneri, auto-intersezioni; riparazione automatica o per singolo problema, unione dei gusci, rimesh.
- **Taglio planare** con anteprima della sezione; **taglio lungo la superficie** su un percorso disegnato (superficie di taglio non planare).
- **Incastri**: perni e sedi (cilindro, cono, rettangolo, poligono) con giochi, smussi e verifiche; proposti automaticamente perpendicolari alla faccia di taglio.
- **Colora**: colori per triangolo come filamenti dello slicer (riempimento fino agli spigoli, pennello, triangolo); esportati in 3MF per Bambu Studio, OrcaSlicer e PrusaSlicer e in OBJ.
- **Componenti**: nomi, colori, materiali, gruppi, visibilità.
- **Esportazione** STL / OBJ+MTL / 3MF (con i colori per lo slicer): modello completo o selezione, un file o uno per componente, appoggio sul piatto, verifica di chiusura.
- **Progetti** salvati nel browser (IndexedDB) con cronologia completa, salvataggio automatico e recupero dopo una chiusura accidentale; annulla/ripeti e pannello Cronologia.
- **Installazione su Ubuntu** con systemd e Nginx; **aggiornamenti** versionati, sequenziali, con backup e ripristino automatico, anche dall'interfaccia.

## Sviluppo
```bash
npm install
npm run gen-models      # modelli di test in public/models/
npm test                # typecheck + tutte le suite di test
npm run dev             # http://localhost:5173  (prototipo Fase 0: /prototype.html)
```

## Installazione sul server (Ubuntu 24.04)
```bash
npm run release -- --first                 # crea release/vibecut-1.0.0.tar.gz
# sul server:
mkdir vibecut && tar -xzf vibecut-1.0.0.tar.gz -C vibecut && cd vibecut
sudo ./install.sh --port 8080
```
Aggiornamenti: `npm run release -- patch|minor|major`, poi caricare il pacchetto dalla finestra ⓘ
dell'applicazione o `sudo vibecut update vibecut-X.Y.Z.tar.gz`. Dettagli: **`docs/INSTALL.md`**.

## Scorciatoie
Ctrl/⌘+O importa · Ctrl/⌘+S salva il progetto · Ctrl/⌘+E esporta · Ctrl/⌘+Z / Ctrl/⌘+Y annulla/ripeti ·
1/2/3 modalità di visualizzazione · F inquadra · H vista iniziale · Canc elimina · Esc deseleziona · F1 guida.

## Documentazione
- `docs/MANUALE-UTENTE.md` – **manuale d'uso** (consultabile anche nell'app: pulsante ? o F1)
- `docs/INSTALL.md` – installazione, configurazione, aggiornamento, ripristino
- `docs/TECHNICAL-DOCS.md` – architettura, protocollo del worker, comandi, changelog
- `docs/GEOMETRY-ENGINE.md` – motore di taglio; `docs/VIEWER.md` – viewer e importatori
- `docs/PHASE-0-REPORT.md` … `docs/PHASE-10-REPORT.md` – funzionalità, test, risultati e limitazioni per fase
- `CHANGELOG.md` – modifiche per versione (usato dai pacchetti di aggiornamento)

## Licenze delle dipendenze
Solo licenze permissive: MIT (React, Three.js, three-mesh-bvh, Vite, fflate), Apache-2.0 (manifold-3d,
TypeScript; fake-indexeddb solo nei test), ISC (earcut), BSD-2-Clause (lib3mf, solo nei test). Il backend
usa solo moduli standard di Node.js. MeshLib è escluso perché la sua licenza non consente l'uso commerciale gratuito.
