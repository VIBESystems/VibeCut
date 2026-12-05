# VibeCut – Rapporto Fase 4 · Taglio planare

## Realizzato
- Motore `engine/planeCut.ts`: `Manifold.splitByPlane` (robusto, faccia di taglio generata e chiusa da
  Manifold); tagli multipli applicati in sequenza a tutte le parti; separazione facoltativa delle parti
  non connesse (`decompose`); verifica di **corrispondenza delle facce di taglio** (area complanare al
  piano sul lato + e sul lato −) e conservazione del volume.
- Operazione `planeCut` (`model/cutOps.ts`): lato da mantenere (entrambi / + / −), analisi completa di
  ogni parte, verdetto dettagliato.
- Piano mondo → spazio locale del componente (`model/planeMath.ts`): normale trasformata con Aᵀ, valido
  anche con rotazione e scala non uniforme. Le parti mantengono la trasformazione del componente.
- Strumento **Taglio planare**: piani multipli (schede), gizmo sposta/ruota sul piano attivo, preset
  ⟂X/⟂Y/⟂Z, inversione, posizione lungo la normale (cursore), punto numerico, inclinazione e direzione,
  serie di piani paralleli (numero, passo); **anteprima in tempo reale**: contorno della sezione (BVH,
  ricalcolato durante il trascinamento) e clipping del lato +/−; dopo il taglio: verdetto e scelta delle
  parti da conservare. Tutto annullabile.
- Errori comprensibili: piano esterno al modello, modello non solido ("ripararlo prima").

## Test (`npm run test:planecut`, 12/12)
Taglio del busto (3 solidi: anche l'avambraccio viene separato), cosce con/senza separazione, piano
inclinato (scarto facce 5e-14), 3 piani paralleli (7 parti), piani non paralleli, lato +/− (inversione),
parti pronte per le booleane (diagnostica con intersezioni), piano esterno, modello aperto, piano mondo →
locale su componente ruotato/traslato/scalato (volumi identici), 590k triangoli in 3,8 s.
Browser: anteprima con sezione e clipping, trascinamento del piano con il gizmo, taglio (3 solidi,
facce corrispondenti 503,98/503,98 mm²), scelta delle parti da conservare, undo, serie di 3 piani con un
piano inclinato (6 solidi), nessun errore in console.

## Limitazioni
- Il clipping di anteprima mostra l'interno della mesh (non una superficie di chiusura): la chiusura reale
  viene creata solo con il taglio.
- "Mantieni lato +/−" si riferisce al primo piano; con più piani si usa la scelta delle parti dopo il taglio.
