# VibeCut – Rapporto Fase 6 · Sistema di incastri

## Realizzato
- **Facce di taglio come metadati**: ogni parte prodotta da un taglio (planare o lungo la superficie)
  memorizza le proprie facce di taglio (triangoli, area, normale verso la parte compagna) con una chiave
  condivisa con la compagna. Lo strumento propone solo le facce realmente presenti sulla superficie di
  entrambe le parti selezionate (verifica con il BVH: le facce ereditate da tagli precedenti vengono scartate).
- **Motore** (`engine/connectors.ts`, booleane Manifold-3D):
  forme cilindro, cono, rettangolo (con rotazione), poligono di N lati ("personalizzato");
  modalità maschio/femmina (perno unito ad A, sede in B) o perno separato (sedi in A e B, perni come
  componenti indipendenti); parametri: diametro / lati / larghezza × profondità, diametro in punta,
  altezza in B, radice/profondità in A, gioco radiale, gioco in profondità, smusso in punta e invito
  all'imbocco delle sedi, rotazione. Conicità definita sulla quota assoluta (stesso angolo per perno e sede).
  Le sedi coprono tutta la lunghezza del perno (necessario sulle facce di taglio curve).
- **Verifiche** (un incastro non valido non viene creato): sede che finisce nel vuoto (parete sfondata o
  troppo vicina al bordo), radice del perno non ancorata in A, interferenza nell'assemblaggio (perno
  contro parte forata), distanza minima tra i centri, parametri non validi, parti non solide.
- **Posizionamento** (`engine/connectorPlacement.ts`): automatico (punto più distante dal bordo, poi
  campionamento del punto più lontano, distanza dai bordi + ingombro della sede, punti interni anche alla
  faccia della compagna; griglia di accelerazione), oppure con clic sulla faccia di A (B nascosta),
  rimuovibile singolarmente; asse = normale della faccia o personalizzato.
- **Strumento Incastri**: scelta di A/B (inversione), suggerimenti di tolleranza "resina" / "FDM" come
  valori di partenza modificabili (nessun valore imposto), anteprima di perni (oro) e sedi (blu), parte B
  trasparente, vista esplosa lungo l'asse, rapporto della verifica.
- **Modifica ed eliminazione**: la definizione (parametri, posizioni, geometrie di partenza, perni
  separati) è salvata in entrambe le parti; "Aggiorna" ricalcola dalle geometrie di partenza, "Elimina"
  le ripristina. Le geometrie di partenza sono protette dalla pulizia automatica della memoria.

## Test (`npm run test:connectors`, 16/16)
Posizionamento sulla faccia curva della spalla; maschio/femmina sulla spalla con **compenetrazione tra
A' e B' assemblati misurata con Manifold in modo indipendente** (3·10⁻⁷ mm³); faccia planare con
normale corretta; cilindro (volume della sede = π(r+t)²(h+tP) ±3%), cono, rettangolo ruotato, esagono;
tolleranze 0,05 / 0,25 mm; smussi; 3 perni separati senza compenetrazione; sede che sfonda una parete
sottile (rifiutata); incastro vicino al bordo (rifiutato); incastri troppo vicini (rifiutati); faccia troppo
piccola (avviso); clic fuori dalla faccia; parametri non validi.

Browser: taglio planare → selezione delle due parti → faccia comune 462 mm² → posizionamento automatico
(busto + braccio) → anteprima → creazione (interferenza 0) → modifica in cono e in perni separati (2
componenti "Perno") → eliminazione → annulla; inversione A/B e aggiunta con clic (clic fuori dalla faccia
rifiutato). Nessun errore in console.

## Problemi trovati e risolti
Compenetrazione sulle facce curve (sedi estese), verso dello smusso d'invito, conicità diversa tra perno e
sede, clic fuori dalla faccia accettato per proiezione, trasparenza residua dopo l'inversione A/B.

## Limitazioni
- La forma "personalizzata" è un prisma poligonale regolare: non si può usare una mesh arbitraria come perno.
- L'anteprima nel viewer non mostra gli smussi (solo le sagome); le geometrie reali sì.
- Gli incastri sono definiti per una coppia di parti alla volta.
