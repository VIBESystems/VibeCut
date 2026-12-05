# VibeCut – Rapporto Fase 8 · Esportazione

## Realizzato
- Writer (`engine/io/exporters.ts`), eseguiti nel worker (`model/exportOps.ts`):
  - **STL** binario (coordinate mondo; più componenti fusi in un file o un file ciascuno);
  - **OBJ** con un `o` per componente e **MTL** con il colore di ciascuno (archivio ZIP con .obj + .mtl);
  - **3MF** (core, unità mm): un oggetto mesh per componente in coordinate locali con materiale
    (`basematerials`: nome + colore), posizione/rotazione/scala nella trasformazione dell'elemento della
    build; i **gruppi** diventano oggetti composti (parti di un unico oggetto in Bambu Studio).
- Opzioni: modello completo (componenti visibili) o selezione; un file unico o **un file per
  componente** (ZIP); **posizioni relative** della scena oppure **appoggia sul piano** (Z = 0 per tutta
  l'esportazione, posizioni relative mantenute) con centratura facoltativa su un punto del piatto
  (predefinito 128 × 128 mm, piatti Bambu da 256 mm); **verifica** delle geometrie prima della scrittura
  (blocca o avvisa se un componente non è chiuso/manifold); colori e materiali quando il formato li
  supporta (avviso per STL).
- Finestra **Esporta** (barra superiore, Ctrl/⌘+E). Il file viene creato nel browser e scaricato:
  nessun invio al server.

## Verifiche (`npm run test:export`, 10/10)
| Verifica | Strumento | Esito |
|---|---|---|
| Reimportazione 3MF: oggetti, nomi, colori, posizioni (bounding box ±0,001 mm), volumi, gruppo multiparte | VibeCut | ✔ |
| Lettura formale del 3MF: 4 oggetti mesh, 3 elementi di build, 4 materiali | **lib3mf** (3MF Consortium) | ✔ |
| Apertura: 3 oggetti, `manifold = yes`, numero di facce corretto | **Bambu Studio 02.09.02.62** CLI `--info` | ✔ |
| Riesportazione come progetto Bambu: nomi conservati, la "Basetta" ha 2 parti | Bambu Studio `--export-3mf` + VibeCut | ✔ |
| **Slicing**: G-code generato (455 layer) | Bambu Studio `--slice` | ✔ |
| OBJ+MTL: 4 oggetti con colore del materiale | **Blender** (headless) + VibeCut | ✔ |
| STL: 81 022 triangoli | **Blender** + VibeCut | ✔ |
| Esportazione separata (ZIP, 4 file validi), sola selezione, blocco/avviso per geometria aperta | VibeCut | ✔ |

Browser: esportazione 3MF (1,62 MB) con gruppo e appoggio sul piano → download intercettato →
reimportazione nell'app (nomi, colori, gruppo come oggetto unico); OBJ un file per componente (ZIP);
STL della selezione (avviso "colori non supportati"). Nessun errore in console.

## Problemi trovati durante le verifiche
- Lo slicing con la CLI senza profilo stampante usa un volume 200×200×100 mm: il test usa la scena
  scalata al 75% e centrata sul piatto da 200 mm. Con un profilo reale (es. X1 256 mm) i limiti sono quelli della stampante.
- Oggetti sotto Z = 0 o fuori dal piatto vengono rifiutati dallo slicer: aggiunta l'opzione "appoggia sul
  piano" con centratura sul piatto.

## Limitazioni (dichiarate)
- **Colori in Bambu Studio**: i colori sono scritti come materiali 3MF standard (verificati con lib3mf,
  VibeCut e Blender per l'OBJ), ma la CLI di Bambu Studio **non li assegna ai filamenti** (usa il
  filamento predefinito). Ho provato ad aggiungere metadati di progetto Bambu parziali: l'assegnazione
  degli estrusori viene conservata ma i colori no e lo slicer registra errori interni, quindi la soluzione
  non è stata adottata. Il comportamento dell'**interfaccia grafica** di Bambu Studio all'apertura (eventuale
  dialogo di abbinamento dei colori) **non è stato verificato**: l'ho potuto provare solo da riga di comando.
- STL non supporta colori; il formato OBJ+MTL è letto correttamente da Blender ma non è stato provato in altri slicer.
- PrusaSlicer/OrcaSlicer/Cura non sono installati: compatibilità non verificata con questi programmi.
