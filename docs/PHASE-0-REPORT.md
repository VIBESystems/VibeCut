# VibeCut – Rapporto Fase 0

**Studio di fattibilità e prototipo del motore geometrico** · 4 dicembre 2026

## Esito sintetico

Il taglio organico lungo un percorso disegnato sulla superficie **funziona e produce geometrie reali**:
due solidi indipendenti, chiusi, 2-manifold (accettati da Manifold-3D), senza auto-intersezioni, con la
superficie di taglio interna al modello. Il taglio della spalla (test di accettazione principale) è
superato su mesh da 75k e da 590k triangoli, sia nei test headless sia nell'interfaccia nel browser.

Limite principale della validazione: i modelli di test sono **procedurali** (SDF organica generata da noi),
non miniature reali scolpite/scaricate; vedi §6.

## 1. Tecnologie analizzate

| Tecnologia | Versione | Licenza | Valutazione |
|---|---|---|---|
| React + TypeScript | 19.3 / 7.0 | MIT / Apache-2.0 | Adottate. |
| Vite | 8.4 | MIT | Adottato: worker ES module e asset `.wasm` nativi. |
| Three.js | 0.187 | MIT | Adottato per visualizzazione. |
| three-mesh-bvh | 0.10 | MIT | **Aggiunto** (non era in lista): raycast, closest point, intersezioni, BVH serializzabile tra worker e UI. Essenziale per disegno e verifiche. |
| Web Workers | standard | – | Adottati: tutta l'elaborazione è nel worker. |
| Manifold-3D (WASM) | 3.5.5 | Apache-2.0 | Adottato come **validatore indipendente** e generatore dei modelli di test (levelSet). WASM 543 KB, funziona in worker senza SharedArrayBuffer/COOP-COEP. |
| earcut | 3.2 | ISC | Adottato: triangolazione 2D del contorno (base del cap). |
| lib3mf WASM (`@3mfconsortium/lib3mf`) | 2.5.0-fix.2 | BSD-2-Clause | Disponibile e con licenza compatibile. **Non usato** in Fase 0 (il 3MF non è richiesto dalla fase). Da integrare in Fase 1 per l'export. |
| MeshLib (`@meshinspector/meshlib`) | – | **Non commerciale** (licenza AMV Consulting: uso solo non commerciale/educativo; uso commerciale = licenza a pagamento) | **Escluso**: incompatibile con un prodotto commerciale senza licenza a pagamento. Il pacchetto npm `meshlib` è un progetto diverso (Lowfab). |
| poly2tri / cdt2d | – | BSD-3 / MIT | Valutati per triangolazione vincolata; sostituiti da earcut + flip di Delaunay vincolato propri (meno fragili con punti quasi collineari). |
| CGAL (WASM non ufficiali) | – | GPL/LGPL | Escluso per licenza e assenza di binding WASM mantenuti. |

### Compatibilità browser
Tutto il codice usa API standard supportate da Chrome/Edge/Firefox/Safari recenti: WebGL2, Worker di tipo
`module`, WebAssembly MVP. Manifold-3D è compilato senza thread (nessun requisito di cross-origin isolation).
**Verificato solo su Chrome** (macOS); Firefox e Safari non sono stati provati.

## 2. Tecnologie effettivamente utilizzate e motivazioni

- **Algoritmo di taglio proprio in TypeScript** (incisione + separazione + cap), non booleani:
  un booleano con un utensile solido richiede di costruire un volume che contenga l'intero braccio senza
  toccare torso/testa: non garantibile in pose arbitrarie. L'approccio topologico è esatto (nessun
  ricampionamento, parti che combaciano perfettamente) e locale.
- **Manifold-3D come verifica indipendente**: un secondo codice, diverso dal nostro, conferma che le parti
  sono 2-manifold e ne calcola volume e genere.
- **three-mesh-bvh** per tutte le query spaziali (UI e verifiche).
- **Motore in TypeScript puro e senza dipendenze dal DOM**: gira identico nel worker e in Node (test).
  Se in Fase 1 servissero prestazioni maggiori, i moduli sono isolati e portabili in WASM (Rust/C++).

## 3. Algoritmi implementati

Dettagli in `docs/GEOMETRY-ENGINE.md`. In sintesi:
1. Raycast BVH → punti di superficie; densificazione con proiezione; levigatura di Taubin.
2. Incisione "plane walk" con split esatto degli spigoli (fallback Dijkstra contato).
3. Separazione per flood fill con controlli di coerenza.
4. Cap: piano di Newell/PCA → test poligono semplice → earcut → raffinamento + Delaunay vincolato → sollevamento armonico.
5. Assemblaggio con orientamenti opposti del cap.
6. Verifiche: topologia completa, Manifold-3D, auto-intersezioni BVH, contenimento del cap, coerenza volumi.

## 4. Test effettuati

Modelli (generati con `npm run gen-models`, Manifold `levelSet`):
- `humanoid-standard.stl` – figura umanoide 120 mm, 75 098 triangoli, genere 0, giunzioni organiche (smooth union), cintura con 12 creste e tasca;
- `humanoid-high.stl` – stessa figura, 590 066 triangoli;
- `torus.stl` – toro, genere 1 (test negativo).

I punti di controllo dei test sono generati con raggi dall'interno della zona anatomica (come clic
dell'utente); da lì la pipeline è identica a quella dell'interfaccia. Comando: `npm run test:engine`.

| Test | Esito | Parti (mm³) | Contorno | Cap | Tempo |
|---|---|---|---|---|---|
| V0 – i validatori rilevano difetti introdotti | ✔ | – | – | – | – |
| **T1 – taglio circolare spalla** (75k) | ✔ | 4 159,5 + 36 198,3 | 292 v / 54,8 mm | 2 658 tri | 0,9 s |
| T2 – taglio irregolare coscia (contorno non planare 5,1 mm) | ✔ | 3 710,7 + 36 647,1 | 378 v / 72,2 mm | 2 582 tri | 0,9 s |
| T3 – zona complessa (cintura con creste + tasca) | ✔ | 15 741,6 + 24 616,1 | 448 v / 85,1 mm | 3 276 tri | 0,9 s |
| **T4 – spalla su alta densità** (590k) | ✔ | 4 167,3 + 36 235,8 | 775 v / 54,8 mm | 17 771 tri | 6,9 s |
| T5 – collo irregolare su alta densità | ✔ | 4 367,7 + 36 035,4 | 590 v / 41,2 mm | 7 708 tri | 6,2 s |
| T6 – mano libera tremolante (240 punti) + levigatura | ✔ | 4 157,7 + 36 200,0 | 443 v / 61,0 mm | 3 347 tri | 0,9 s |
| N1 – percorso a "8" (deve essere rifiutato) | ✔ rifiutato | – | – | – | – |
| N2 – anello su toro, non separante (deve essere rifiutato) | ✔ rifiutato | – | – | – | – |

Per **ogni** parte di T1–T6: 0 bordi aperti, 0 spigoli/vertici non-manifold, 0 spigoli con orientamento
incoerente, normali verso l'esterno, 1 componente, genere 0, 0 triangoli degeneri, accettata da
Manifold-3D (stesso volume del nostro calcolo), 0 auto-intersezioni; cap interno al modello al 100 %
dei punti testati; errore relativo sui volumi ≤ 3·10⁻¹¹.

Coerenza fisica: il braccio staccato misura 4 159,5 mm³ sul modello standard e 4 167,3 mm³ su quello ad
alta densità (+0,2 %, differenza dovuta alla diversa discretizzazione della stessa SDF); stimato a mano
da capsule ed ellissoide ≈ 3 600 mm³ + raccordo della spalla.

**V0 – controllo dei controlli** (sul toro): rimozione di un triangolo → 3 bordi aperti rilevati e
rifiuto di Manifold; triangolo invertito → 3 spigoli incoerenti rilevati; due tori compenetrati →
5 826 coppie di triangoli intersecanti rilevate (Manifold invece li **accetta**); contenimento corretto su
punti interni/esterni.

### Verifica nell'interfaccia (Chrome, build di produzione, `vite preview` temporaneo)
- caricamento STL 75k in 162 ms e 590k in 1,1 s (parsing, saldatura e BVH nel worker);
- disegno a clic e a mano libera sulla superficie; Annulla rimuove l'intero tratto;
- Modifica: trascinamento di un punto sulla superficie (54,8 → 67,5 mm), levigatura (→ 58,1 mm),
  doppio Annulla ripristina esattamente lo stato iniziale;
- T1 nel browser: stesso identico rapporto di Node (volumi, cap, contorno), Manifold WASM nel worker OK;
- T4 (590k) nel browser: taglio in 7,2 s con **60 fps medi** sul thread UI e pausa massima di 56 ms
  (caricamento finale della geometria in GPU) → le elaborazioni non bloccano l'interfaccia;
- N2 nel browser: errore `LOOP_NOT_SEPARATING` mostrato all'utente, nessuna geometria prodotta;
- nessun errore in console.

Screenshot: `docs/images/t4-shoulder-cut-high-density.jpg`.

## 5. Risultati

- Il taglio non planare lungo un contorno disegnato funziona e produce due solidi realmente indipendenti
  e validi, verificati da 5 controlli indipendenti oltre all'ispezione visiva.
- Le parti condividono esattamente la superficie di taglio: combaciano senza tolleranze.
- I casi non validi vengono rifiutati con un codice d'errore e la posizione, mai con risultati errati silenziosi.
- Le parti di ogni test sono salvate in `test-output/<test>/part-N.stl` per la verifica esterna (slicer).

## 6. Limitazioni conosciute

1. **Modelli di test procedurali**: superfici pulite, chiuse e senza difetti. Miniature reali (STL da
   scansione/sculpt) spesso hanno buchi, spigoli non-manifold, gusci sovrapposti, auto-intersezioni: oggi
   il motore li **segnala** ma non li ripara; il taglio fallisce se il percorso attraversa una zona difettosa.
2. **Cap come grafico di altezza**: contorni la cui proiezione sul piano medio non è semplice vengono rifiutati.
3. **Cap in zone fortemente concave**: la membrana armonica potrebbe uscire dal solido; rilevato
   (contenimento/auto-intersezioni) ma non corretto automaticamente. Nessun test lo ha provocato.
4. **Plane walk ≠ geodetica**: con clic molto distanti il percorso segue la sezione normale tra i punti.
   L'anteprima mostra comunque il percorso proiettato effettivamente usato.
5. **Disegno solo su facce visibili**: per chiudere un anello attorno al braccio l'utente deve ruotare la vista
   (tasto destro) durante il disegno; nessun aiuto automatico (es. chiusura sul retro).
6. **Costo delle verifiche** su mesh grandi (~5 s su 590k, soprattutto auto-intersezioni): disattivabili in UI.
7. **Memoria**: `DynamicMesh` usa array JS per l'adiacenza; stimato adeguato fino a qualche milione di
   triangoli, non misurato oltre 590k.
8. **Browser verificato**: solo Chrome su macOS.
9. Un singolo taglio alla volta, solo STL in ingresso, nessun export dall'interfaccia (non richiesti in Fase 0).

## 7. Problemi ancora da risolvere

- Riparazione dell'input (buchi, non-manifold, auto-intersezioni) prima del taglio, senza MeshLib.
  Candidati: Manifold `Manifold.ofMesh` con merge + riparazioni proprie; ricostruzione via levelSet come
  ultima risorsa (ricampiona: perdita di dettaglio).
- Strategia per cap che escono dal solido: proiezione/rilassamento vincolato o cap per sezioni (offset
  verso l'interno), oppure suggerimento all'utente di modificare il percorso.
- Contorni non proiettabili: parametrizzazione del disco (es. Tutte/armonica su contorno 3D) invece del
  grafico di altezza.
- Messaggio di N1: il percorso a "8" viene rifiutato correttamente ma con il codice "passa due volte per lo
  stesso punto" (rilevato già in fase di proiezione), non con un messaggio specifico di incrocio.

## 8. L'architettura è adeguata per proseguire?

Sì, con le riserve sopra. Separazione verificata: viewer (`src/viewer`), percorso (`src/path`),
motore (`src/engine`), worker (`src/worker`), UI (`src/ui`). Il motore è puro TypeScript, testabile in Node
e già eseguito nel worker; i punti caldi sono isolati e portabili in WASM se necessario.

## 9. Raccomandazioni per la Fase 1

1. Validare su **miniature reali** (fornite dall'utente o con licenza chiara) prima di costruire altro:
   è il rischio principale non ancora coperto.
2. Pipeline di **analisi e riparazione** dell'input, con licenze permissive.
3. Incastri/perni di allineamento sul cap (tipico per la stampa di miniature in parti) tramite booleani
   Manifold sulla superficie di taglio — qui Manifold diventa operativo, non solo validatore.
4. Export STL/3MF (lib3mf WASM, BSD-2) delle parti.
5. Robustezza del cap: fallback per contorni non proiettabili e cap che escono dal solido.
6. Disegno: snap/aiuto alla chiusura sul lato nascosto, anteprima del cap prima del taglio.
7. Test su Firefox e Safari; misure di memoria su mesh > 2M triangoli.
