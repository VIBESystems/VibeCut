# VibeCut – Rapporto Fase 1

**Struttura dell'applicazione e visualizzatore 3D** · 4 dicembre 2026

## Esito sintetico

La Fase 1 è completa. L'applicazione si avvia senza errori, importa STL, OBJ e 3MF nel worker,
visualizza modelli fino a 1,87 milioni di triangoli mantenendo 60 fps sul thread dell'interfaccia, e il
motore di taglio della Fase 0 accetta i modelli importati in tutti e tre i formati con risultati identici.
Tutti i test della Fase 0 continuano a passare senza modifiche al motore.

## 1. Cosa è stato realizzato

### Struttura
```
src/app/        applicazione React: layout, componenti UI, store, servizi, registro strumenti
src/viewer/     SceneViewer (Three.js) + AxesGizmo
src/model/      ingest: oggetto importato → modello di lavoro (saldatura, BVH, buffer)
src/engine/     motore geometrico (Fase 0, invariato) + io/ (STL/OBJ/3MF) + meshBuffers
src/worker/     worker geometrico multi-modello + client a promesse
src/path/       strumento percorso (Fase 0), ora agganciato a un'interfaccia `PathHost`
src/prototype/  prototipo Fase 0, conservato su /prototype.html come banco di prova del motore
src/testing/    modelli e casi di test condivisi
```

### Interfaccia
- Barra superiore: Nuovo (con conferma), Importa, Vista iniziale, Inquadra, modalità solido / wireframe / solido + wireframe, apertura/chiusura dei pannelli.
- Pannello strumenti: registro degli strumenti (Fase 1: Seleziona), opzioni di visualizzazione (assi, griglia, bounding box), promemoria comandi.
- Pannello componenti: elenco con colore, triangoli, visibilità, rimozione; selezione sincronizzata con il viewport; doppio click per inquadrare.
- Pannello proprietà: nome, file e formato, triangoli, vertici, dimensioni X/Y/Z, bounding box, tempo di import; analisi (volume, area, chiuso, non-manifold, orientamento, gusci, genere, degeneri, Manifold-3D); avvisi di importazione.
- Barra di stato: operazione in corso con fase, totali della scena, dimensioni della selezione, unità, fps.
- Import anche con trascinamento dei file sul viewport e con Ctrl/⌘+O; scorciatoie 1/2/3, F, H, Esc.
- Layout responsivo (compatto sotto 1280 px, cassetti sotto 900 px).

### Viewer
Importazione STL/OBJ/3MF, rotazione/zoom/panoramica, inquadratura automatica, tre modalità di
visualizzazione, vista iniziale, inquadra selezione, indicatore assi XYZ, griglia, selezione per click
con bounding box, informazioni su dimensioni/triangoli/bounding box. Dettagli: `docs/VIEWER.md`.

### Integrazione con il motore
- Il worker è diventato multi-modello (`import`, `analyze`, `remove`, `cut` con `modelId`).
- L'analisi alla Fase 0 (`analyzeTopology` + `manifoldCheck`) gira nel worker su ogni modello importato.
- Il prototipo Fase 0 usa lo stesso worker e lo stesso protocollo dell'app.

## 2. Modifiche tecniche al codice esistente (documentate)

| Modifica | Motivo | Impatto sul motore |
|---|---|---|
| Protocollo worker: `load` → `import` + `analyze`; `cut` richiede `modelId` | più modelli nella scena; analisi separata per mostrare il modello subito | nessuno |
| `PathTool` dipende da un'interfaccia `PathHost` invece che dalla classe del viewer del prototipo | riuso futuro con `SceneViewer` | nessuno |
| `src/ui/App.tsx` → `src/prototype/PrototypeApp.tsx`, `src/viewer/Viewer.ts` → `src/prototype/PrototypeViewer.ts` | separare il prototipo dall'app | nessuno |
| Nuove dipendenze: `fflate` (MIT, ZIP 3MF); `@3mfconsortium/lib3mf` (BSD-2, **solo sviluppo/test**) | import 3MF; riferimento indipendente nei test | nessuno |

I file del motore di taglio (`cutEngine`, `embedPath`, `capSurface`, `dynamicMesh`, `meshValidation`,
`selfIntersection`, `containment`, `manifoldAdapter`, `stl`) **non sono stati modificati**.

## 3. Test eseguiti e risultati

### Automatici (`npm test` = typecheck + `test:engine` + `test:io`)

| Suite | Esito |
|---|---|
| TypeScript (strict) | nessun errore |
| Motore Fase 0 (V0, T1–T6, N1, N2) | **9/9**, volumi identici alla Fase 0 |
| Import (`test:io`) | **12/12** |

Dettaglio `test:io` (i file di riferimento OBJ e 3MF sono scritti da librerie terze, non dal nostro codice):
- OBJ da `OBJExporter` di three.js: 75 098 triangoli, volume identico all'STL, chiuso.
- OBJ con casi limite (quad, indici negativi, `v/vt/vn`, CRLF, continuazione di riga, 2 oggetti, indice errato): cubo 1000 mm³ e tetraedro 1/6 mm³ esatti, avvisi corretti.
- 3MF da **lib3mf** (libreria ufficiale): oggetto singolo identico all'STL.
- 3MF da lib3mf con unità centimetri, traslazione, **specchiatura**, oggetto composto annidato con rotazione: volumi corretti e positivi, posizioni attese, conversione unità segnalata.
- Errori gestiti con messaggio: ZIP corrotto, formato sconosciuto, OBJ senza facce.
- **Compatibilità motore**: taglio T1 eseguito su modello importato da STL, OBJ e 3MF → validi, braccio 4 159,460 / 4 159,460 / 4 159,459 mm³; modello 3MF accettato da Manifold-3D.

### Nel browser (Chrome macOS, build di produzione servita con `vite preview` temporaneo, poi spento)
| Verifica | Risultato |
|---|---|
| Avvio applicazione | ✔ nessun errore né avviso in console |
| Import STL + OBJ + 3MF + 3MF scena in un'unica operazione | ✔ 6 componenti, 525 686 triangoli, avviso unità cm→mm |
| Visualizzazione scena 3MF con trasformazioni | ✔ posizioni, specchiatura e gruppo corretti |
| Rotazione (trascinamento), zoom (rotella), panoramica (tasto destro) | ✔ |
| Vista iniziale (H), solido / wireframe / solido + wireframe (1/2/3) | ✔ |
| Selezione per click nel viewport, deselezione su sfondo | ✔ sincronizzata con pannello e barra di stato |
| Visibilità, rimozione, Nuovo con conferma (Annulla / Rimuovi tutto) | ✔ |
| Modello 1 870 724 triangoli (93,5 MB) | ✔ visibile in 1,9 s, analisi in 5,3 s, 60 fps, pausa max 75 ms, nessuna pausa > 100 ms |
| Rotazione e wireframe sul modello da 1,87M | ✔ 60 fps, pausa max 18–19 ms |
| Layout a 1050 px e 760 px | ✔ compatto / cassetti |
| Prototipo Fase 0 (/prototype.html), taglio T1 | ✔ VALIDO, volumi identici |

Problemi trovati durante i test e **risolti** prima della chiusura:
1. titolo della pagina rimasto "Fase 0";
2. i pannelli non si chiudevano quando la finestra si restringeva dopo l'avvio;
3. nome degli oggetti OBJ senza nome (`humanoid-three-exporter_1` → nome del file);
4. indicatore assi poco leggibile (ingrandito).

## 4. Limitazioni note

1. **Modelli di test procedurali o generati da librerie**: non sono ancora stati provati file reali
   provenienti da slicer (PrusaSlicer, Bambu Studio, Cura) né miniature scaricate. In particolare i 3MF
   degli slicer usano spesso l'estensione Production e metadati propri: il parser li supporta in teoria,
   ma non è verificato su quei file.
2. OBJ: i poligoni non convessi vengono triangolati a ventaglio (risultato errato per poligoni concavi; c'è un avviso).
3. 3MF: materiali, colori, texture e beam lattice ignorati; nessun supporto per 3MF cifrati (Secure Content).
4. Selezione per oggetto intero (componente), non per faccia o regione.
5. Memoria: il modello esiste in tre copie (file → worker, worker, GPU/thread UI); con 1,87M triangoli
   nessun problema, non misurato oltre.
6. Il ridimensionamento reale della finestra non è stato possibile con l'automazione (finestra massimizzata):
   il comportamento responsivo è stato verificato con l'app dentro un iframe di larghezza ridotta.
7. Lo Shift+trascinamento per la panoramica non è stato verificabile con l'automazione (il modificatore
   non viene inoltrato durante il trascinamento); la panoramica con il tasto destro è verificata.
8. Browser verificato: solo Chrome su macOS.
9. Nessuna persistenza della scena (ricaricare la pagina svuota la scena): non richiesta in Fase 1.

## 5. Comandi

```bash
npm install
npm run gen-models        # modelli di test (≈35 s)
npm run gen-models:xl     # opzionale: modello da 1,87M triangoli per test di carico (≈160 s, 94 MB)
npm test                  # typecheck + test motore + test import
npm run dev               # app su http://localhost:5173 ; prototipo Fase 0 su /prototype.html
npm run build             # build statica in dist/
```

## 6. Raccomandazioni per la Fase 2

1. Prima di aggiungere strumenti, provare 3MF reali esportati dagli slicer e alcune miniature reali.
2. Integrare lo strumento di taglio come strumento registrato (`registerTool`) usando `PathTool` con
   `SceneViewer` (l'interfaccia `PathHost` è già pronta) e il comando `cut` del worker per `modelId`.
3. Le parti risultanti dal taglio diventeranno nuovi componenti della scena tramite `ModelService`.
