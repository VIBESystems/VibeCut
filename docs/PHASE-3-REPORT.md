# VibeCut – Rapporto Fase 3 · Analisi e riparazione delle mesh

## Analisi (`engine/repair/meshDiagnostics.ts`)
Rileva, con gravità (critico / grave / avviso / info), numero di elementi e riparazione disponibile:
buchi (componenti connesse dei bordi aperti, corrette anche con normali incoerenti), bordi aperti,
vertici duplicati (entro 1e-6 × diagonale), facce duplicate, normali incoerenti, normali invertite
(gusci con volume negativo **non** contenuti in un altro guscio), cavità interne (vuoti legittimi, non
segnalati come errori), spigoli e vertici non-manifold, componenti scollegati, intersezioni tra gusci
diversi e auto-intersezioni dello stesso guscio (BVH), triangoli degeneri (altezza relativa),
idoneità alle booleane (Manifold-3D + intersezioni). Fornisce la geometria per evidenziare nel
viewport bordi aperti (rosso), spigoli non-manifold (magenta), intersezioni (giallo).

## Riparazioni (`engine/repair/meshRepair.ts`, operazione `repair` in `model/repairOps.ts`)
| Riparazione | Metodo |
|---|---|
| Duplicati | saldatura vertici entro tolleranza (griglia), poi rimozione facce ripetute (copie) e coppie opposte (pareti a spessore zero) |
| Degeneri | collasso dei lati cortissimi ("aghi"), flip del lato lungo dei "cappucci" |
| Normali | orientamento coerente per visita attraverso gli spigoli con due facce, poi capovolgimento dei gusci invertiti (non delle cavità) |
| Non-manifold | "unglue": accoppiamento delle facce attorno a ogni spigolo secondo il lato del materiale (ordinamento angolare + normale), ricostruzione dei vertici come componenti degli angoli incollati. La geometria non cambia |
| Buchi | membrana armonica del motore di taglio (Fase 0) sul contorno del buco; ventaglio dal baricentro se il contorno non è proiettabile; limite facoltativo di spigoli |
| Gusci | separazione in componenti, rimozione dei gusci piccoli (soglia % del volume), unione booleana Manifold dei gusci compenetrati (con pulizia dei vertici quasi coincidenti, mantenuta solo se il solido resta valido) |
| Ricostruzione volumetrica | ultima risorsa: SDF (distanza da BVH, segno da parità di raggi a maggioranza) + `Manifold.levelSet`; ricampiona la superficie |
| Automatica | duplicati → degeneri → normali → non-manifold → buchi → normali → duplicati |

**Verifica**: ogni riparazione restituisce la diagnostica rifatta sul risultato; l'interfaccia mostra
"prima / dopo" per ogni problema e il verdetto (chiuso + Manifold). **Reversibilità**: ogni riparazione
crea una nuova versione; l'originale importato non viene mai modificato; annullabile; opzione
"crea una copia riparata" per lasciare invariato il componente.

## Test (`npm run test:repair`, 15/15)
Modello integro (0 problemi, pronto per booleane); conteggio buchi con normali incoerenti; buchi chiusi
(volume entro 1%); buchi oltre il limite dichiarati ancora aperti; 30% normali capovolte; guscio
invertito; 172 facce + 37 551 vertici duplicati; 40 triangoli degeneri a "cappuccio"; spigolo e vertice
non-manifold (due cubi → due solidi validi); gusci compenetrati (4 405 coppie → 0, cavità riconosciuta);
frammenti; separazione; riparazione automatica di difetti combinati; ricostruzione volumetrica (−0,5% volume).
Ogni test verifica anche che la geometria di partenza non sia stata modificata.

Browser: file difettosi importati, analisi, riparazione automatica (solido valido), chiusura buchi +
annulla, correzione non-manifold come copia, unione gusci con intersezioni, evidenziazione nel viewport,
nessun errore in console.

## Problemi trovati e risolti
Cavità interne scambiate per normali invertite (e "corrette" in modo distruttivo); vertici sdoppiati
lungo le cuciture di Manifold (ora fusi con `mergeFromVert/mergeToVert`); falsi positivi di
auto-intersezione tra triangoli che si toccano in vertici coincidenti; conteggio dei buchi errato con
normali incoerenti; ordine saldatura/duplicati; soglia dei degeneri; prestazioni (chiavi numeriche).

## Limitazioni
- Manifold-3D accetta solidi che si toccano lungo uno spigolo: la nostra analisi li segnala comunque.
- La chiusura dei buchi con contorni molto contorti usa un ventaglio, che può intersecare la superficie
  (l'analisi successiva lo rileva).
- Le auto-intersezioni dello stesso guscio si risolvono solo con la ricostruzione volumetrica (perdita di dettaglio).
- La prima analisi dopo il caricamento della pagina è più lenta (avvio di WASM e JIT).
