# VibeCut – Visualizzatore 3D e importazione (Fase 1)

## 1. Responsabilità

| Modulo | Responsabilità | Thread |
|---|---|---|
| `src/engine/io/` | parsing STL/OBJ/3MF → triangle soup in mm | worker |
| `src/model/ingest.ts` | saldatura, BVH, normali, spigoli unici, bounding box | worker |
| `src/worker/` | conserva le mesh di lavoro, risponde a import/analisi/rimozione/taglio | worker |
| `src/viewer/SceneViewer.ts` | rendering, camera, navigazione, selezione, griglia, bounding box | UI |
| `src/viewer/AxesGizmo.ts` | indicatore assi XYZ | UI |
| `src/app/services/modelService.ts` | coordina worker, viewer e store | UI |
| `src/app/store/sceneStore.ts` | metadati della scena e stato dell'interfaccia | UI |

Regola: sul thread dell'interfaccia non si esegue **nessun** calcolo proporzionale alla dimensione del
modello. Il viewer riceve buffer pronti (posizioni, indice, normali, spigoli) e il BVH serializzato,
che viene solo deserializzato (operazione O(1)).

## 2. Importazione

### STL
Binario e ASCII (parser della Fase 0, invariato). Unità assunte: mm.

### OBJ (`engine/io/obj.ts`)
- `v`, `f` con `v`, `v/vt`, `v//vn`, `v/vt/vn`; indici negativi; continuazione `\`; CRLF; commenti.
- Poligoni con più di 3 lati triangolati a ventaglio (corretto per poligoni convessi; avviso in UI).
- Ogni `o` diventa un componente; senza `o` un unico componente con il nome del file.
- Facce con indici non validi scartate con avviso. Normali, UV e materiali ignorati.
- Unità: l'OBJ non le definisce → mm.

### 3MF (`engine/io/threeMF.ts`)
- ZIP letto con fflate (MIT); modello radice da `_rels/.rels` (fallback `3D/3dmodel.model`).
- Oggetti mesh, oggetti composti (anche annidati), riferimenti `p:path` dell'estensione Production.
- Trasformazioni di `<item>` e `<component>` (matrice 4×3, vettori riga); trasformazioni speculari
  (determinante negativo) invertono l'ordine dei vertici per mantenere le normali verso l'esterno.
- Unità `micron`/`millimeter`/`centimeter`/`inch`/`foot`/`meter` convertite in mm (avviso in UI).
- Ogni `<item>` della build diventa un componente.
- Ignorati: materiali, colori, texture, beam lattice, slice.
- Parser proprio (scansione dei tag) perché `DOMParser` non esiste nei Web Worker; lib3mf (WASM ufficiale
  del 3MF Consortium, BSD-2) è usato nei test come **scrittore di riferimento indipendente**.

### Ingest (`model/ingest.ts`)
1. saldatura esatta dei vertici (stessa funzione della Fase 0);
2. BVH three-mesh-bvh: **riordina l'indice in place**; l'indice riordinato è quello che usano il
   viewer, il motore e i `faceIndex` dei percorsi;
3. normali ai vertici pesate per area, indice degli spigoli unici (wireframe), bounding box.

Dopo la visualizzazione il worker esegue l'**analisi** (topologia della Fase 0 + Manifold-3D) come
richiesta separata, così il modello compare subito e le proprietà si completano dopo.

## 3. Viewer (`SceneViewer`)

- **Convenzioni**: Z in alto, mm, triangoli CCW visti dall'esterno.
- **Navigazione** (OrbitControls con smorzamento): sinistro = rotazione, destro o Shift+sinistro =
  panoramica, rotella = zoom.
- **Inquadratura automatica** al primo import (vista isometrica, che diventa la "vista iniziale");
  agli import successivi si inquadra tutta la scena mantenendo la direzione di vista.
- **Vista iniziale** (H): isometrica sull'intera scena. **Inquadra** (F): selezione o scena.
- **Modalità**: solido, wireframe, solido + wireframe (tasti 1/2/3). Il wireframe usa `LineSegments`
  con indice di spigoli unici calcolato nel worker e lo **stesso buffer di posizioni** del solido
  (nessuna duplicazione in GPU, nessun calcolo `wireframe` di three.js sul thread UI).
- **Selezione**: click (spostamento < 4 px, durata < 600 ms) → raycast su tutti i BVH visibili, si
  sceglie l'intersezione più vicina; evidenziazione emissiva + bounding box. Click sullo sfondo o Esc
  deseleziona. La selezione è sincronizzata con il pannello Componenti.
- **Indicatore assi XYZ**: scena separata disegnata in un riquadro 116×116 px in basso a sinistra,
  con la stessa orientazione della camera.
- **Griglia** sul piano Z minimo della scena, passo "rotondo" (1-2-5 × 10ⁿ mm) adattato alle dimensioni.
- **Strumenti futuri**: `overlay` (gruppo per sovrapposizioni) e `getComponentObjects(id)` (mesh + BVH)
  sono il punto d'aggancio per gli strumenti delle fasi successive.

## 4. Interfaccia

```
┌──────────────── barra superiore: Nuovo · Importa │ Vista iniziale · Inquadra │ Solido/Wire/Entrambi ──┐
│ Strumenti        │                                                │ Componenti (lista, visibilità,    │
│ (registro)       │                 viewport 3D                    │ rimozione)                         │
│ Visualizzazione  │                                                │ Proprietà (dimensioni, triangoli,  │
│ Navigazione      │  [assi XYZ]                       [notifiche]  │ bounding box, analisi)             │
├──────────────── barra di stato: operazione in corso · totali scena · selezione · mm · fps ──────────┤
```

- Import: pulsante, Ctrl/⌘+O, trascinamento sul viewport; più file insieme.
- "Nuovo" chiede conferma con una finestra dell'app (non un dialog nativo).
- Responsivo: sotto 1280 px i pulsanti mostrano solo l'icona; sotto 900 px i pannelli diventano
  cassetti sopra il viewport, chiusi all'avvio e quando la finestra si restringe.
- Registro strumenti (`app/tools/registry.ts`): ogni fase registra il proprio strumento
  (`id`, etichetta, icona, aiuto, pannello opzioni, `activate`/`deactivate`). In Fase 1: "Seleziona".

## 5. Prestazioni misurate (Chrome, macOS, build di produzione)

| Modello | Triangoli | File | Visibile dopo | Analisi completa | FPS durante import | Pausa max UI |
|---|---|---|---|---|---|---|
| humanoid-standard.stl | 75 098 | 3,8 MB | ~0,1–0,3 s | ~0,5 s | 60 | — |
| humanoid-xl.stl | 1 870 724 | 93,5 MB | 1,9 s | 5,3 s | 60 | 75 ms (upload GPU) |

Con il modello da 1,87M triangoli: rotazione a 60 fps in solido e in solido + wireframe; passaggio al
wireframe a 60 fps (pausa max 19 ms).
