# VibeCut – Rapporto Fase 5 · Taglio aderente alla superficie

## Realizzato
- **Integrazione del motore della Fase 0** come operazione del worker `surfaceCut`
  (`model/surfaceCutOps.ts`). **Garanzia**: se il risultato non supera TUTTE le verifiche del motore
  (chiusura, orientamento, normali, manifold, Manifold-3D, auto-intersezioni, superficie di taglio
  interna, coerenza dei volumi) l'operazione fallisce con un messaggio comprensibile e non produce
  geometrie: nessun risultato corrotto entra nel documento.
- Messaggi d'errore con indicazioni operative per ogni codice del motore (percorso che si incrocia,
  non separante, contorno troppo contorto, mesh non valida, superficie che esce dal modello in zone
  concave/sottili, superficie che attraversa il modello con percorsi frastagliati).
- **Editor del percorso** (`app/tools/surfacePathEditor.ts`) nello spazio LOCALE del componente
  (funziona su componenti trasformati): clic, mano libera, chiusura sul primo punto, inserimento /
  spostamento (sulla superficie) / eliminazione dei punti, percorsi aperti e chiusi, levigatura (Taubin),
  ricampionamento, anteprima del percorso proiettato, annulla/ripeti locali (Ctrl/⌘+Z gestito dallo
  strumento), rotazione con il tasto destro durante il disegno, **raggi X** per le zone nascoste
  (percorso sempre visibile in trasparenza).
- **Percorsi salvati nel documento** (`doc.extras.surfacePaths`), modificabili e riproiettati se la
  geometria del componente cambia.
- Le parti risultanti mantengono la trasformazione e memorizzano la **superficie di taglio** (per gli
  incastri della Fase 6), il ruolo (parte staccata / principale) e il percorso di controllo.

## Modifiche documentate al motore della Fase 0 (robustezza)
1. **Candidati multipli per la superficie di taglio** (`cutEngine.ts`): prima il metodo validato della
   Fase 0 (Newell → PCA); solo se la membrana esce dal solido o la proiezione non è semplice si provano
   la normale media della superficie lungo il contorno, la PCA e una combinazione. I test della Fase 0
   danno risultati identici (il primo candidato riesce sempre).
2. **Corde vietate** (`capSurface.ts`): quando il percorso passa molto vicino a sé stesso, due vertici non
   consecutivi del contorno possono essere già collegati sulla superficie; la triangolazione del cap
   poteva riusare quello spigolo creando uno spigolo con 3 facce (rifiutato dalle verifiche). Ora tali
   corde vengono sempre suddivise e mai ricreate dai flip di Delaunay. Effetto sui test della Fase 0:
   T4/T5 (alta densità, che avevano corde di questo tipo) cambiano di ~0,02% di volume, sempre validi.
3. `containment.ts`: tester riutilizzabile (BVH costruito una volta), stessa logica.

## Test (`npm run test:surfacecut`, 10/10)
Spalla tramite l'operazione dell'app; zona concava (fondo dell'ascella); superficie irregolare (T2) e
zona complessa (T3); zig-zag ad alta frequenza (rifiutato: superficie che attraversa il modello);
contorno "a clessidra" quasi chiuso su sé stesso (prima rifiutato per spigolo non-manifold, ora valido);
aletta di 0,8 mm (valida); toro non separante (errore con indicazione); mesh non chiusa (rifiutata,
nessuna geometria creata); 590k triangoli spalla + collo (17,5 s); **campione di 40 anelli casuali**:
37 validi, 2 rifiutati con messaggio, 1 non costruibile — nessun risultato non valido accettato.
Regressione Fase 0: 9/9.

Browser (Chrome): disegno a clic su modello da 590k e da 75k triangoli con rotazione della vista durante
il disegno, chiusura sul primo punto, levigatura, raggi X, taglio rifiutato con spiegazione (percorso
mal disegnato), **taglio riuscito del collo disegnato a mano** (testa staccata, tutte le verifiche ✔),
annulla, salvataggio / ricaricamento di un percorso, Ctrl+Z locale. Nessun errore in console.

## Problemi trovati e risolti
- Il percorso scompariva dopo una notifica: il contesto degli strumenti veniva ricreato a ogni render
  dell'app e scollegava l'editor (`ToolPanel` ora usa un contesto stabile; riguardava anche il taglio planare).
- Spigolo non-manifold con contorni ravvicinati (corde vietate, vedi sopra).

## Limitazioni
- **Disegno nelle zone interne** (es. il lato del braccio rivolto verso il torso): con i clic dalle viste
  frontale e posteriore il tratto di chiusura viene proiettato sull'ascella; il taglio viene rifiutato
  con spiegazione. Occorre ruotare la vista dentro l'ascella e aggiungere punti sul lato interno, oppure
  tagliare più in basso. Un aiuto automatico (anello generato attorno all'arto) non è implementato.
- Percorsi molto frastagliati vengono rifiutati invece di essere semplificati automaticamente.
- Il taglio richiede un solido chiuso e manifold (usare prima "Analisi e riparazione").
