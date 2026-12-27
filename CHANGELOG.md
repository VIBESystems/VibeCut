# Changelog

Tutte le modifiche rilevanti di VibeCut, una sezione per ogni versione rilasciata.

La numerazione segue il [Semantic Versioning](https://semver.org/lang/it/) (`MAGGIORE.MINORE.PATCH`):

| Parte | Quando aumenta |
|---|---|
| **PATCH** | correzioni di errori, testi, documentazione; nessuna nuova funzionalità |
| **MINORE** | nuove funzionalità compatibili; l'aggiornamento è automatico |
| **MAGGIORE** | modifiche incompatibili che richiedono un intervento manuale (indicato in **⚠️ Azioni richieste**) |

Gli aggiornamenti sono **sequenziali**: ogni pacchetto dichiara la versione da cui aggiorna (`requires`)
e l'agente li applica uno dopo l'altro. Voci: **Aggiunto**, **Modificato**, **Corretto**, **Rimosso**, **Sicurezza**.

## [Non rilasciato]

## [1.12.1] – 2026-12-27

### Corretto
- Modalità **Anello**: con il metodo *Stampo* (quello predefinito) il taglio attraversava il corpo fino all'altro
  braccio invece di staccare l'arto. Ora un anello viene sempre tagliato con l'*Incisione*, anche se ne ritocchi i
  punti o lo riprendi dai percorsi salvati; per gli altri contorni resta il metodo scelto.

## [1.12.0] – 2026-12-26

### Aggiunto
- Taglio lungo la superficie, modalità **Anello**: clic su un braccio, una gamba, un dito o il collo e il percorso
  gira da solo attorno all'arto, anche sul lato nascosto verso il corpo che non si riesce a cliccare. Cliccando
  sull'attaccatura (es. tra spalla e busto) l'anello si mette di traverso e *Incisione* stacca tutto l'arto con la
  spalla. **Altro orientamento** propone gli altri anelli possibili attorno allo stesso punto. Se la superficie di
  taglio non supera le verifiche (superfici a maglia, amigurumi), il taglio riprova da solo con l'anello spostato
  di pochi decimi di millimetro.

## [1.11.6] – 2026-12-26

### Corretto
- Incisione attorno a un braccio vicino alla spalla: in un angolo concavo del contorno la superficie di taglio
  poteva passare appena sotto la superficie del modello e il taglio veniva rifiutato. Ora la scelta della
  superficie di taglio controlla anche questi attraversamenti e, se serve, la rigenera in quell'angolo.

## [1.11.5] – 2026-12-26

### Corretto
- Incisione attorno a un braccio (o a una gamba) disegnata girando il modello: il tratto tra un punto messo
  davanti e uno messo dietro tornava indietro sulla superficie e il taglio veniva rifiutato. Ora i tratti tra
  punti messi da viste diverse girano attorno alla superficie lungo la sezione tra i due punti.

## [1.11.4] – 2026-12-26

### Corretto
- Taglio a stampo: le zone del modello attraversate dallo stampo che non toccano il contorno disegnato (es.
  l'altro braccio dietro la spalla) restano nella parte principale invece di diventare un buco.
- Taglio a stampo, direzione automatica: la vista con cui hai disegnato vale solo se il contorno ti sta di
  fronte; per un anello visto di taglio (attorno a un braccio, a una gamba) torna la direzione perpendicolare
  al contorno, come prima della 1.11.2.

## [1.11.3] – 2026-12-26

### Corretto
- Disegna: il tratto tra due punti è esattamente ciò che vedi sotto la linea dritta tra i due clic (ogni punto
  ricorda la posizione della camera). Prima, accanto a rilievi o vicino ai bordi, la linea poteva infilarsi nelle
  pieghe o saltare su un'altra parte del modello davanti alla zona (da una parte all'altra dell'oggetto).

## [1.11.2] – 2026-12-26

### Corretto
- Taglio a stampo con un contorno disegnato a mano: il pezzo staccato è esattamente la zona disegnata. Prima lo
  stampo veniva estruso lungo il piano medio dei punti, che su superfici curve (petto, testa, braccio) è
  inclinato rispetto alla vista: il taglio andava oltre i punti scelti. Ora la direzione automatica è la vista
  con cui hai messo i punti.

## [1.11.1] – 2026-12-15

### Corretto
- Disegna: il tratto tra due punti scelti segue la vista con cui hai messo il punto (resta dritto come lo
  vedi sullo schermo e prende la superficie visibile); prima, guardando il modello di sbieco, la linea piegava
  seguendo i triangoli.

## [1.11.0] – 2026-12-15

### Aggiunto
- Taglio a stampo: nella bozza si sceglie **Dopo il taglio**: pezzo libero oppure perno tondo, a D o a L
  (visibile in giallo nella bozza); Approva crea taglio e perni insieme.
- Incastri: **perno a L** (sezione a L, non ruota nella sede).

### Modificato
- Lo stampo arancione non si mostra più alla chiusura del contorno: compare mentre si regolano gli smussi
  (B / N) o con la casella *mostra lo stampo*; le zone in elenco si vedono come contorno.

## [1.10.1] – 2026-12-15

### Modificato
- Taglio lungo la superficie: tra due punti scelti la linea va dritta da un punto all'altro (sezione della
  superficie con un piano per i due punti) invece di seguire i triangoli; il contorno non è più frastagliato.
- Il *contorno liscio automatico alla chiusura* ora è spento di serie: il contorno resta sui punti scelti
  (si addolcisce a mano con Modifica, Leviga o Contorno liscio).
- Mentre si segnano i punti l'anteprima arancione dello stampo non si mostra: compare a contorno chiuso.

### Corretto
- Passando a un altro strumento (es. Incastri) e tornando, il percorso disegnato, le impostazioni dello stampo
  e la direzione fissata venivano persi.

## [1.10.0] – 2026-12-15

### Aggiunto
- Taglio a stampo: **smusso del bordo visibile**. Una scanalatura a 45° lungo il contorno, sul pezzo e sulla sede, che nasconde la giunzione; nell'anteprima è l'anello rosso. Il rapporto indica quanti mm³ toglie.
- **Smussi col mouse**: tieni premuto **B** (bordo) o **N** (fondo) e muovi il mouse; l'anteprima cambia in tempo reale e accanto al cursore compare il valore. Se la bozza era aperta, al rilascio del tasto viene ricalcolata.

### Modificato
- L'anteprima arancione dello stampo mostra solo la parte che entra nel modello: non sporge più dalla superficie.

## [1.9.1] – 2026-12-14

### Modificato
- Taglio a stampo: la sezione **Zone da tagliare** è ora in cima al pannello. Segni più zone con **+ Aggiungi zona**, le vedi in elenco, puoi **modificarle o eliminarle una per una**, e **Costruisci bozza** le mostra tutte insieme prima di tagliare. Le zone restano anche cambiando strumento.
- Taglio lungo la superficie: punti e maniglie del contorno hanno una dimensione fissa sullo schermo, così avvicinandosi non coprono più la zona da tagliare. Frecce e anelli di Trasforma e del taglio planare più piccoli.

### Corretto
- L'app diventava una pagina vuota passando a Trasforma (o a un altro strumento) dopo aver aperto *Taglio lungo la superficie* senza un solo componente selezionato, oppure deselezionando con la bozza visibile. Inoltre un errore nel pannello di uno strumento non chiude più tutta l'app.

## [1.9.0] – 2026-12-13

### Aggiunto
- Taglio lungo la superficie: **taglio a stampo** (nuovo metodo predefinito). Il contorno viene estruso come una formina per biscotti lungo la direzione da cui guardi e il pezzo viene staccato con operazioni booleane: bordo dritto e fondo piatto per costruzione, anche su modelli bitorzoluti o con contorni disegnati a mano. Si regolano **profondità**, **svasatura**, **smusso del fondo** e **gioco**; l'anteprima arancione mostra lo stampo prima del taglio. Con una **linea aperta** il modello viene diviso in due lati lungo la linea. Il metodo precedente resta disponibile come *Incisione*.
- Taglio a stampo: **più contorni in un solo taglio** (*Aggiungi un altro contorno*: es. i due occhi e la bocca, un solo passo nella cronologia) e **bozza** (*Costruisci bozza*: vedi i pezzi colorati e sfilati dalla sede, poi *Approva* o *Torna a modificare*).
- **Adatta al bordo**: il cerchio (o un contorno) si aggancia da solo al solco o all'attaccatura attorno a un occhio, un naso, un bottone; poi puoi ritoccare a mano i punti.
- Forme del percorso: **Ruota** (±15°) e numero di **Punti** del cerchio/ellisse.
- Trasforma: **Altezza di stampa** in mm (scala uniforme dell'insieme selezionato, posato sul piano) e **Vista esplosa** con *Esplodi* / *Ricomponi*.
- Analisi e riparazione: **Semplificazione** (meno triangoli mantenendo la forma, es. da milioni a 300 mila per la FDM), con verifica del solido.
- Incastri: **perno a D** (cilindro con un lato piatto, non ruota nella sede); **Duplica** e **Sposta** (con un clic sulla faccia) per ogni incastro.

## [1.8.0] – 2026-12-12

### Aggiunto
- Taglio lungo la superficie: **contorno liscio**. Quando chiudi un percorso disegnato a mano attorno a una zona (bocca, naso, macchia…), il contorno viene ricostruito con la sua forma generale e proiettato sulla superficie visto di fronte, come il Cerchio: sui modelli bitorzoluti (amigurumi, modelli fatti con l'IA) non segue più ogni bozzetto e il taglio non viene più rifiutato. Intensità leggera / media / forte, pulsante manuale e opzione automatica (attiva di serie); *Annulla punto* torna al percorso disegnato.

### Modificato
- Cerchio ed ellisse: anche i tratti tra un punto e l'altro sono proiettati visti di fronte, per un contorno ancora più regolare.

## [1.7.0] – 2026-12-12

### Aggiunto
- Taglio lungo la superficie: opzione **fondo piatto (per incastri)**, attiva di serie. La parte staccata (occhio, bocca, naso…) ha il retro piano, come un tappo, invece di una faccia curva che segue la forma del contorno: perni e prolungamenti hanno un appoggio piatto. Se in quella zona non è possibile (es. anello attorno a un braccio) si usa la superficie normale, con un avviso.

## [1.6.1] – 2026-12-12

### Modificato
- Incastri: le etichette **A / B** non stanno più sopra i pezzi ma appena fuori, dal lato opposto all'altra parte, collegate al pezzo da una linea guida. Non coprono più i pezzi piccoli né la zona dell'incastro.

## [1.6.0] – 2026-12-11

### Aggiunto
- Incastri: nuovo tipo **prolungamento del pezzo tagliato**. Il pezzo staccato (es. l'occhio) continua dentro l'altra parte con la forma del proprio contorno sulla faccia di taglio e si restringe verso la punta; la sede ha la stessa forma con il gioco. Regolabili lunghezza, rientro dal bordo, restringimento e tolleranze.
- Taglio lungo la superficie: il cerchio/ellisse si può **spostare** (maniglia bianca al centro) e **allargare o restringere** (maniglia arancione sul bordo) trascinandoli nella scena, anche dopo averlo spostato.

### Corretto
- Incastri: dopo aver creato gli incastri la coppia di parti resta riconosciuta anche quando la faccia di taglio è coperta del tutto; cambiando selezione le anteprime vengono tolte dalla scena.
- Messaggio del taglio rifiutato per intersezioni: suggerisce *Adatta a ellisse* / *Cerchio* per occhi, naso e musetto.

## [1.5.0] – 2026-12-11

### Aggiunto
- Taglio lungo la superficie: modalità **Cerchio** (clic sul centro + trascina per il raggio) per occhi, bottoni, nasi… Il contorno è proiettato sulla superficie dalla direzione di vista: liscio anche su modelli molto irregolari (generati con l'IA, a punti d'uncinetto). **Larghezza** e **Altezza** trasformano il cerchio in un'ellisse.
- **Adatta a cerchio** / **Adatta a ellisse**: sostituiscono un percorso disegnato a mano con la forma che meglio lo approssima.

### Corretto
- Taglio lungo la superficie rifiutato ("la superficie di taglio esce dal modello") attorno a elementi in rilievo circondati da un solco, come gli occhi degli amigurumi: ora, se serve, la superficie di taglio scende in automatico dentro il pezzo (calotta) e l'elemento si stacca con tutte le verifiche superate.
- Su modelli molto densi (milioni di triangoli) la verifica delle auto-intersezioni scambiava per intersezioni i contatti di pochi micron sul bordo del taglio: ora sono segnalati come avviso, non bloccano.

## [1.4.2] – 2026-12-11

### Corretto
- Incastri: cambiando tipo (es. da *maschio su A / femmina su B* a *maschio su B / femmina su A*) l'anteprima dei perni vecchi restava visibile sopra quella nuova. Ora resta solo la nuova, modificabile anche con le maniglie.
- Incastri: se la coppia aveva già incastri creati, cambiando tipo il perno vecchio restava nella geometria. Ora gli incastri esistenti vengono eliminati in automatico (si ripristinano con Annulla) e i nuovi perni vengono riproposti con le dimensioni impostate.

## [1.4.1] – 2026-12-11

### Aggiunto
- Incastri: nuova opzione **maschio su B / femmina su A**. Il perno passa sull'altra parte senza scambiare le parti: etichette nella scena, anteprima, posizioni proposte, campi (*Altezza in A*, *Radice in B*…) e maniglie si aggiornano da soli. Riaprendo incastri creati così, l'opzione viene riconosciuta e resta modificabile.

### Corretto
- Incastri: modificando incastri esistenti dopo aver scambiato i ruoli, il ricalcolo ripartiva dalla geometria sbagliata.

## [1.4.0] – 2026-12-09

### Aggiunto
- Incastri: nella scena le due parti sono indicate dalle etichette **A · perno** e **B · sede** (seguono *Inverti A / B* e la vista esplosa).
- Incastri: perni **rastremati** (cilindro, rettangolo, poligono): pieni alla base e più stretti verso la punta. *Restringimento in punta (%)* (predefinito 15%) e *Inizio restringimento (% altezza)* (predefinito 50%). La sede nella femmina segue lo stesso profilo allargato del gioco radiale, quindi il gioco resta costante anche nel tratto che si restringe.
- Incastri: **maniglie arancioni** sui perni nella scena: trascinandole si allarga o restringe la sezione (diametro, oppure larghezza e profondità del rettangolo) in tempo reale, con la misura accanto alla maniglia.

### Modificato
- Gli incastri creati con le versioni precedenti restano dritti quando vengono modificati (restringimento 0%).

## [1.3.0] – 2026-12-07

### Aggiunto
- Taglio planare limitato a una zona ("Larghezza del taglio"): con *limita il taglio a una zona del piano* si regolano larghezza e altezza del piano e vengono tagliati solo i contorni della sezione dentro la zona (in rosso); quelli fuori (in grigio, es. una spada alla stessa altezza del collo) restano interi. La zona si sposta con il gizmo e si ruota attorno alla normale in "Ruota piano". Le parti riunite conservano volume e colori; se le sezioni scelte non separano il modello il taglio viene rifiutato con un messaggio.

## [1.2.2] – 2026-12-07

### Corretto
- Incastri: il posizionamento automatico proponeva posizioni in cui la sede o la radice del perno uscivano dal pezzo (facce curve del taglio lungo la superficie, parti sottili), poi rifiutate con "la sede esce dalla parte B". Ora ogni posizione viene verificata in profondità (sede e radice dentro il pezzo, con 0,3 mm di margine) e quelle che escono vengono scartate.

### Aggiunto
- Nell'elenco degli incastri, avviso accanto alle posizioni in cui la sede esce dal pezzo (anche per quelle aggiunte con clic).

## [1.2.1] – 2026-12-07

### Corretto
- Taglio lungo la superficie rifiutato ("la superficie di taglio esce dal modello") sui 3MF colorati in Bambu Studio: all'importazione i triangoli dipinti solo in parte venivano suddivisi in moltissimi triangoli minuscoli. Ora, di predefinito, ogni triangolo prende il colore prevalente e la geometria resta quella del file (come nella 1.1.0).

### Aggiunto
- Opzione *3MF degli slicer: suddividi i triangoli dipinti in parte* (pannello Strumenti → Importazione) per chi vuole i confini dei colori più fedeli.

## [1.2.0] – 2026-12-05

### Aggiunto
- **Colori per lo slicer (stampa multicolore)**: nuovo strumento **Colora** con filamenti numerati come nello slicer (1 = primo estrusore/slot AMS), modalità **Riempimento** (colora la zona collegata e si ferma agli spigoli più acuti dell'angolo scelto o dove inizia un altro colore; *Intero guscio*; *Solo facce simili*), **Pennello** (raggio in mm, solo le facce rivolte verso di te), **Triangolo**, **Gomma**, *Cancella colori*, *Colora il resto*, filamento base per componente.
- Importazione 3MF dei colori degli slicer: pittura multicolore di **Bambu Studio / OrcaSlicer** (`paint_color`) e **PrusaSlicer** (`mmu_segmentation`), anche dei triangoli dipinti solo in parte (suddivisi in triangoli veri, mesh sempre chiusa); estrusore per oggetto e per parte; colori dei filamenti dalla configurazione del progetto; colori per triangolo della specifica 3MF. I filamenti del file si uniscono a quelli del progetto (stesso colore = stesso filamento).
- Esportazione dei colori: **3MF** con la pittura nei formati di Bambu Studio/OrcaSlicer e PrusaSlicer (più i colori per triangolo della specifica 3MF), **OBJ** con un materiale per filamento. Verificato con Bambu Studio: il 3MF esportato viene suddiviso nei filamenti giusti (cambi di filamento nel G-code).
- I colori seguono le operazioni: tagli, scala, riparazioni e incastri conservano i colori delle superfici esistenti; le facce nuove (taglio, sedi) prendono il filamento base. Annulla/ripeti e progetti salvati includono i colori.
- **Incastri automatici**: selezionando una sola parte tagliata la parte compagna viene trovata da sola; dopo un taglio il pulsante **Crea incastri →** apre lo strumento con i perni già proposti. Numero automatico (1–3) in base alla lunghezza utile della faccia e **Allineamento**: lungo il lato più lungo della faccia, orizzontale (affiancati) o verticale (uno sopra l'altro). Il pannello indica l'orientamento dei perni (es. "asse orizzontale, X").

### Modificato
- Le versioni dipinte di una geometria condividono la mesh (in memoria, nel viewer e nei progetti salvati): solo i colori occupano spazio in più.
- Formato dell'archivio dei progetti: la mesh è salvata a parte; i progetti delle versioni precedenti restano apribili.

## [1.1.0] – 2026-12-05

### Aggiunto
- Aggiornamenti da GitHub: il server controlla periodicamente le Release di `VIBESystems/VibeCut` e l'applicazione mostra la notifica "Aggiornamento X.Y.Z disponibile" a tutti gli utenti.
- Finestra ⓘ, dopo l'accesso amministratore: note di rilascio delle versioni disponibili, *Scarica e installa* (download dei pacchetti della sequenza con verifica SHA-256 e installazione con backup e ripristino automatico), *Controlla ora*.
- `npm run release -- <patch|minor|major> --publish`: commit, tag, push e pubblicazione della Release su GitHub in un solo comando.

### Modificato
- L'interfaccia segue l'aggiornamento dal momento della richiesta fino alla presa in carico dell'agente (niente stati vecchi mostrati per qualche secondo).
- Avviso di versione diversa con pulsante *Ricarica*; chi non è amministratore vede quale versione è disponibile.

### Corretto
- Una sequenza di aggiornamenti poteva far scattare il limite di riavvii di systemd lasciando il servizio fermo (`StartLimitBurst=30`, `reset-failed` prima di ogni riavvio).

## [1.0.1] – 2026-12-05

### Aggiunto
- Manuale d'uso (`docs/MANUALE-UTENTE.md`) e guida in linea nell'applicazione (pulsante ? nella barra superiore, tasto F1).

## [1.0.0] – 2026-12-05

### Aggiunto
- Visualizzatore 3D professionale, importazione STL/OBJ/3MF (Fase 1).
- Gestione delle geometrie: trasformazioni, unità, annulla/ripeti (Fase 2).
- Analisi e riparazione delle mesh (Fase 3).
- Taglio planare (Fase 4) e taglio aderente alla superficie (Fase 5).
- Incastri e connettori (Fase 6).
- Componenti, gruppi, colori e materiali 3MF (Fase 7).
- Esportazione STL, OBJ+MTL e 3MF con opzioni (Fase 8).
- Progetti locali nel browser, salvataggio automatico, recupero, cronologia (Fase 9).
- Installazione su Ubuntu, servizio systemd, Nginx, aggiornamenti versionati con backup e ripristino (Fase 10).
