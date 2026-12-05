# VibeCut – Rapporto Fase 9 · Gestione dei progetti e cronologia

## Scelte tecniche
- **IndexedDB** (non OPFS): OPFS richiede un contesto sicuro (HTTPS o localhost), mentre VibeCut deve
  funzionare anche via HTTP nella rete locale; IndexedDB è disponibile in entrambi i casi e anche nel
  Web Worker, dove vivono le geometrie (`model/projectDb.ts`). I modelli non vengono mai inviati al server.
- **Geometrie per identificativo**: ogni versione di geometria (immutabile) è scritta una sola volta ed è
  condivisa da progetti, salvataggio automatico e stati della cronologia. Un nuovo salvataggio scrive solo
  le geometrie nuove.
- **Radici del BVH salvate**: all'apertura il BVH viene deserializzato, non ricostruito; l'ordine dei
  triangoli resta identico e gli indici di faccia memorizzati (percorsi) restano validi.
- **Cronologia completa** salvata come un unico valore: la serializzazione strutturata conserva i
  riferimenti condivisi tra gli stati (es. facce di taglio), senza duplicazioni.

## Contenuto di un progetto
Cronologia con cursore (quindi: modello originale e geometrie di lavoro, componenti, nomi, colori,
materiali, trasformazioni e posizioni originali, gruppi, percorsi di taglio salvati, tagli effettuati con
facce di taglio, incastri con geometrie di partenza, riparazioni effettuate), impostazioni (modalità di
visualizzazione, assi, griglia, bounding box, unità d'importazione).

## Funzionalità
- Finestra **Progetti**: salva, salva come nuovo, apri, rinomina, elimina (con conferma; le geometrie non
  più usate da alcun progetto vengono rimosse), spazio occupato. Salvataggio rapido Ctrl/⌘+S.
- Nome del progetto nella barra superiore con indicatore di modifiche non salvate (•).
- **Annulla / Ripeti** (Fase 2) e pannello **Cronologia**: elenco degli stati, clic per ripristinare uno
  stato precedente (o successivo, finché non si fa una nuova modifica).
- **Protezione dalla perdita del lavoro**: salvataggio automatico 2,5 s dopo ogni modifica; all'avvio, se
  il salvataggio automatico contiene modifiche non salvate, viene proposto il ripristino; avviso del
  browser se si chiude la pagina con modifiche non salvate. Richiesta di archiviazione persistente al
  primo salvataggio.

## Test (`npm run test:project`, 7/7, IndexedDB simulato con fake-indexeddb)
Salvataggio (4 geometrie), nuovo salvataggio e salvataggio automatico senza riscritture, apertura in una
nuova sessione con geometrie e BVH identici byte per byte, indice di faccia di un percorso ancora valido,
cronologia e riferimenti condivisi conservati con annulla/ripeti funzionanti, eliminazione con pulizia
delle sole geometrie non usate, errore per progetto inesistente.

Browser (Chrome): importazione e taglio → salvataggio ("Prova progetto", 3,9 MB) → modifica non salvata
(•) → salvataggio automatico → ricaricamento della pagina → proposta di ripristino → ripristino con la
modifica → ripristino di uno stato dalla cronologia e ritorno → apertura del progetto salvato (stato senza
la modifica). Nessun errore in console.

## Limitazioni
- I progetti esistono solo nel browser in cui sono stati creati (nessuna esportazione/importazione del
  file di progetto: non prevista). Cancellare i dati del sito elimina i progetti.
- La quota di spazio dipende dal browser; un progetto con modelli da milioni di triangoli e lunga
  cronologia può occupare centinaia di MB.
- La cronologia è limitata a 100 stati per progetto.
- L'avviso alla chiusura della pagina è il dialogo standard del browser (testo non personalizzabile);
  non l'ho fatto comparire durante i test automatici per non bloccare il browser.
