# VibeCut – Rapporto Fase 2 · Gestione e preparazione delle geometrie

## Realizzato
- **Archivio centrale delle geometrie** (`src/model/geometryStore.ts`, nel worker): ogni geometria è una
  *versione immutabile* con id. Importazioni e operazioni creano nuove versioni; l'originale importato
  non viene mai modificato (`ComponentDoc.originalGeometryId`).
- **Preparazione unificata** (`prepareGeometry`): BVH con indice riordinato (invariante), normali,
  spigoli unici, statistiche (`engine/meshStats.ts`: triangoli, vertici, bounding box, dimensioni,
  volume, area, **gusci scollegati** con volume/triangoli/ingombro di ciascuno).
- **Documento di scena + cronologia** (`app/store/sceneStore.ts`): componenti con trasformazione
  (posizione, rotazione XYZ in gradi, scala), colore, visibilità, gruppo, materiale; cronologia a
  stati (timeline + cursore, max 100) che si riferisce alle geometrie per id → nessuna duplicazione.
- **Servizio modelli** (`app/services/modelService.ts`): riconcilia automaticamente il viewer con il
  documento (anche dopo undo/redo, scaricando dal worker le geometrie mancanti), operazioni generiche
  `runOperation`, **rilascio delle risorse**: dopo ogni modifica della cronologia il worker conserva solo
  le versioni referenziate (`retain`), il viewer libera le geometrie GPU non usate; memoria visibile
  nella barra di stato.
- **Viewer**: geometrie GPU condivise tra componenti, trasformazioni per componente, raycast nello spazio
  locale, bounding box mondo esatte, selezione multipla (Shift/⌘), gizmo di trasformazione.
- **Strumento Trasforma**: gizmo (sposta/ruota/scala), valori numerici, scala uniforme,
  normalizzazione (*Appoggia sul piano*, *Centra su origine*), *Converti unità della geometria*
  (cm, pollici, m, µm → mm). Unità di importazione per STL/OBJ (il 3MF dichiara la propria).
- Undo/Redo (pulsanti, ⌘Z / ⇧⌘Z / Ctrl+Y), eliminazione con Canc (annullabile).
- Operazioni registrate nel worker (`model/operations.ts`): `scale`, `bakeTransform` (gestisce le
  trasformazioni speculari invertendo i triangoli).

## Test
- `npm run test:model` **10/10**: statistiche (cubo, umanoide = analisi topologica), 3 gusci scollegati,
  invariante indice/BVH (50 raggi), scala ×10 con originale immutato (hash), bake rotazione e specchio
  (normali verso l'esterno), import con unità, rilascio memoria, cronologia (commit/undo/redo/troncamento/limite).
- Regressione: motore Fase 0 9/9, import 12/12.
- Browser (Chrome): trasformazioni numeriche e da gizmo, bounding box mondo, undo/redo, selezione
  multipla, appoggio sul piano, conversione unità con undo/redo, rilascio memoria dopo troncamento e con
  *Nuovo* (0 geometrie), unità di import, gusci di un 3MF, nessun errore in console.
- Problemi trovati e risolti: indice dell'array passato come scala d'unità in `map(ingestObject)`;
  bounding box non aggiornata dopo un undo che ricarica la geometria; ordine degli strumenti; campi
  numerici troppo stretti; visualizzazione di `-0,00`.

## Limitazioni
- Il perno del gizmo è l'origine locale del componente (non il centro della bounding box).
- La superficie mostrata per componenti scalati è quella della geometria non scalata (indicato in UI).
