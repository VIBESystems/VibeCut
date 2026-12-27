# VibeCut – Manuale d'uso

VibeCut prepara i modelli 3D per la stampa: li importa, li controlla e ripara, li taglia in parti
stampabili, aggiunge gli incastri per riassemblarle e li esporta per lo slicer.

**Tutto il lavoro avviene nel tuo browser**: i modelli non vengono mai inviati al server e i progetti
restano salvati sul computer che stai usando.

---

## 1. L'interfaccia

| Zona | Contenuto |
|---|---|
| **Barra superiore** | Nuovo, Progetti, Importa, Esporta, Annulla/Ripeti, viste, modalità di visualizzazione, pannelli, ⓘ Informazioni, ? Guida |
| **Pannello Strumenti** (sinistra) | strumenti di lavoro, opzioni dello strumento attivo, Visualizzazione, Cronologia, Importazione, Navigazione |
| **Vista 3D** (centro) | il modello, la griglia del piano e l'indicatore degli assi XYZ |
| **Pannello Componenti** (destra) | elenco di componenti e gruppi, azioni, proprietà e analisi del componente selezionato |
| **Barra di stato** (in basso) | operazione in corso, numero di componenti e triangoli, memoria, unità, fps |

Il nome del progetto compare accanto al logo; il pallino **•** indica modifiche non salvate.

### Navigare nella vista 3D
- **Tasto sinistro**: ruota · **tasto destro** (o Shift + sinistro): sposta · **rotella**: zoom.
- **Vista iniziale** (H) · **Inquadra** la selezione o tutto (F) · doppio clic su un componente nell'elenco per inquadrarlo.
- Modalità: **Solido** (1), **Wireframe** (2), **Solido + wireframe** (3).
- Nel pannello Strumenti → *Visualizzazione* si accendono/spengono indicatore assi, griglia e bounding box.

### Scorciatoie
| Tasti | Azione |
|---|---|
| Ctrl/⌘ + O | importa file |
| Ctrl/⌘ + S | salva il progetto |
| Ctrl/⌘ + E | esporta |
| Ctrl/⌘ + Z · Ctrl/⌘ + Y (o Ctrl/⌘ + Maiusc + Z) | annulla · ripeti |
| 1 / 2 / 3 | solido / wireframe / solido + wireframe |
| F · H | inquadra · vista iniziale |
| Canc / Backspace | elimina i componenti selezionati (annullabile) |
| F1 | apre questa guida |
| Esc | deseleziona / esce dall'azione in corso |

---

## 2. Importare un modello

- Pulsante **Importa**, **Ctrl/⌘ + O** oppure **trascina i file** sulla vista 3D. Si possono importare più file insieme.
- Formati: **STL** (binario e ASCII), **OBJ** (anche con più oggetti), **3MF** (più oggetti, trasformazioni, unità, colori e materiali; anche i progetti di Bambu Studio, OrcaSlicer e PrusaSlicer con i colori dei filamenti e la **pittura multicolore**, vedi capitolo 9).
- **Unità**: 3MF dichiara la propria unità ed è convertito in millimetri. STL e OBJ non hanno unità: scegli
  prima nel pannello Strumenti → *Importazione* l'unità dei file (millimetri, centimetri, metri, pollici).
  Se ti accorgi dopo che le dimensioni sono sbagliate, usa *Trasforma* → **Converti unità della geometria in mm**.
- Dopo l'importazione ogni oggetto diventa un **componente** e viene **analizzato automaticamente**:
  il pannello Proprietà mostra dimensioni, triangoli, volume, superficie e lo stato della mesh.

**Nuovo** svuota la scena (chiede conferma). Il lavoro precedente resta recuperabile se era salvato in un progetto.

---

## 3. Selezionare e gestire i componenti

- **Clic** su un modello nella vista o su una riga dell'elenco; **Shift/⌘ + clic** per la selezione multipla;
  **Esc** o clic sullo sfondo per deselezionare.
- Nell'elenco: occhio = visibilità, cestino = elimina, **doppio clic sul nome** = rinomina, quadratino colorato = colore.
- Azioni del pannello: **Duplica**, **Raggruppa** (più componenti selezionati), **Togli dal gruppo**,
  **Posizione originale** (annulla gli spostamenti del componente).
- **Gruppi**: si espandono/chiudono, si rinominano e si nascondono insieme; cliccando il gruppo si selezionano
  tutti i suoi componenti. All'esportazione in 3MF un gruppo diventa **un oggetto con più parti**.
- **Proprietà**: nome e colore modificabili, origine del file, dimensioni, bounding box, volume, superficie,
  gusci, materiale (dai 3MF) e risultato dell'analisi.

---

## 4. Trasformare (strumento Trasforma)

1. Seleziona uno o più componenti e scegli **Trasforma**.
2. Modalità **Sposta / Ruota / Scala**: trascina le maniglie nella vista oppure scrivi i valori:
   - *Posizione (mm)*, *Rotazione (°)*, *Scala* (con **Scala uniforme** per mantenere le proporzioni);
   - con più componenti selezionati si inserisce uno spostamento *Δ (mm)* applicato a tutti.
3. *Normalizzazione*:
   - **Porta il punto più basso a Z = 0** – appoggia il modello sul piano;
   - **Centra la bounding box sull'origine in X e Y**;
   - **Converti unità della geometria in mm** – per STL/OBJ importati con l'unità sbagliata.

4. **Altezza di stampa**: scrivi l'altezza finale in mm (es. 100) e premi **Imposta altezza**: i componenti
   selezionati vengono scalati insieme, in proporzione, e posati sul piano (anche le facce di taglio per gli incastri).
5. **Vista esplosa**: con due o più parti selezionate, **Esplodi** le allontana della *Distanza* indicata: la
   parte più grande resta ferma, i pezzi tagliati escono lungo la loro faccia di taglio, come se li sfilassi (puoi premerlo più volte); **Ricomponi** le rimette al loro posto. Si annulla con Ctrl/⌘ + Z.

Le trasformazioni non modificano la geometria originale: **Posizione originale** riporta il componente com'era.

---

## 5. Analisi e riparazione

Un modello è stampabile (e tagliabile) solo se è un **solido chiuso e manifold**. Seleziona **un** componente e scegli **Analisi e riparazione**.

### Leggere l'analisi
In alto il verdetto (*Solido chiuso* o il problema principale), poi l'elenco dei problemi con gravità,
quantità e descrizione:

| Problema | Significato |
|---|---|
| Buchi / bordi aperti | la superficie non è chiusa |
| Spigoli non-manifold | uno spigolo condiviso da più di due triangoli |
| Normali invertite | alcuni triangoli guardano verso l'interno |
| Triangoli degeneri / duplicati | triangoli senza area o ripetuti |
| Gusci compenetrati / auto-intersezioni | parti del modello che si attraversano |
| Cavità | vuoti interni chiusi (non sempre un errore) |

Accanto a ogni problema, **Ripara** applica la correzione specifica.

### Riparare
- **Riparazione automatica** (consigliata): rimozione duplicati, triangoli degeneri, correzione normali,
  correzione non-manifold, chiusura buchi. *Buchi: max spigoli* limita la dimensione dei buchi da chiudere (0 = tutti).
- Riparazioni singole: **Rimozione duplicati**, **Rimozione triangoli degeneri**, **Correzione normali**,
  **Correzione non-manifold**, **Chiusura buchi**.
- *Gusci e booleane*: **Separa componenti** (un componente per ogni guscio), **Unisci gusci** (unione
  booleana dei gusci che si compenetrano; richiede gusci già chiusi), **Rimuovi gusci piccoli** (sotto la soglia % di volume).
- **Semplificazione (meno triangoli)**: i modelli generati con l'IA hanno spesso milioni di triangoli (gli
  slicer avvisano che sono lenti). Scegli un obiettivo (50% / 25% / 10%, *1 milione* per la resina,
  *300 mila* per la FDM, oppure un numero) e premi **Semplifica**: la forma resta la stessa a occhio, il
  rapporto indica lo scostamento in mm e il risultato viene verificato come solido chiuso. Meglio semplificare
  **prima** di tagliare e colorare (i colori vengono riportati per vicinanza: controllali).
- *Ultima risorsa*: **Ricostruzione volumetrica** ricalcola tutta la superficie alla *Risoluzione (mm)*
  indicata. Chiude qualunque modello ma **perde i dettagli più piccoli della risoluzione**.
- **crea una copia riparata** lascia invariato il componente e aggiunge la copia.

Dopo ogni riparazione la tabella *Prima / Dopo* mostra cosa è cambiato. Ogni riparazione si annulla con Ctrl/⌘ + Z.

---

## 6. Taglio planare

1. Seleziona **un** componente e scegli **Taglio planare**. Il modello deve essere un solido chiuso.
2. Posiziona il piano trascinandolo nella vista (maniglie sposta/ruota) o con i valori *Punto (mm)*,
   *Inclinazione (°)* e *Direzione (°)*. Il pulsante di inversione scambia lato + e lato −.
3. Più piani: **+** aggiunge un piano, **−** rimuove quello attivo. *Serie di piani paralleli* crea
   *Numero* piani distanziati di *Passo (mm)* attorno al piano attivo (per affettare un modello alto).
4. *Larghezza del taglio*: con **limita il taglio a una zona del piano** il piano diventa un rettangolo
   (*Larghezza* e *Altezza* in mm, con cursori o valori) centrato sul punto del piano. Vengono tagliati
   solo i contorni della sezione evidenziati in **rosso** (il centro del loro ingombro è dentro la zona);
   quelli in **grigio** restano interi. Esempio: per staccare la testa di un personaggio senza tagliare la
   spada che si trova alla stessa altezza, stringi la zona attorno al collo. Sposta la zona con il gizmo;
   in **Ruota piano** la rotazione attorno alla freccia gialla gira il rettangolo. Se le parti restano
   collegate altrove (es. la mano che tiene la spada tocca la testa) il taglio viene rifiutato: allarga la
   zona o aggiungi un piano. Con la zona le parti non connesse sono sempre separate.
5. *Anteprima*: **Intero**, **Lato +**, **Lato −** per controllare cosa resterà da ogni parte; la sezione è evidenziata.
6. *Taglio*: **Mantieni** entrambi i lati o solo uno; **separa le parti non connesse** crea un componente
   per ogni pezzo staccato (es. due braccia tagliate dallo stesso piano).
7. **Esegui taglio**. Il risultato è verificato: ogni parte è un solido chiuso e indipendente, e la faccia
   di taglio viene memorizzata per gli incastri.

Se il piano non attraversa il modello o il modello non è chiuso, il taglio viene rifiutato con un messaggio.

---

## 7. Taglio lungo la superficie

Taglia seguendo una linea disegnata sul modello (es. attorno a una spalla), con una superficie di
taglio che non deve essere piana.

1. Seleziona **un** componente e scegli **Taglio lungo la superficie**.
2. Modalità **Disegna**: clic = aggiunge un punto · clic e trascina = mano libera · clic sul primo punto
   (verde) = chiude il percorso. Tra due punti la linea va dritta da un punto all'altro **come la vedi
   sullo schermo** nel momento in cui metti il punto (segue la superficie visibile, non i triangoli); per addolcirla usa poi *Modifica* e *Leviga*.
   Mentre disegni l'anteprima arancione dello stampo resta nascosta: compare quando chiudi il contorno.
   Il percorso resta anche se passi a un altro strumento (es. Incastri) e poi torni. In disegno il **tasto destro ruota** la vista (Shift + destro sposta) per raggiungere le zone nascoste.
3. Modalità **Modifica**: trascina un punto · Alt + clic lo elimina · clic sulla superficie ne inserisce uno.
   **Naviga** usa i tasti normali della vista.
   Modalità **Cerchio** (per occhi, bottoni, nasi…): clic sul centro e trascina per il raggio. Il cerchio è
   proiettato sulla superficie guardandola dalla tua direzione: anche su modelli molto irregolari (es.
   generati con l'IA, a punti d'uncinetto) il contorno visto di fronte è un cerchio liscio. Per spostarlo
   trascina la **maniglia bianca** al centro; per allargarlo o restringerlo la **maniglia arancione** sul bordo
   (funzionano anche in *Naviga*, e *Annulla punto* annulla ogni spostamento). Poi regola
   **Larghezza** e **Altezza** (mm) per farne un'ellisse. Hai già disegnato un percorso a mano attorno alla
   zona? **Adatta a cerchio** / **Adatta a ellisse** lo sostituiscono con la forma che meglio lo approssima.
   Modalità **Anello** (per staccare un braccio, una gamba, un dito, la testa): clic sull'arto e il percorso
   gira da solo tutto attorno, passando per il punto cliccato, anche sul lato verso il corpo che non si riesce
   a cliccare. Per staccarlo **dalla spalla** clicca proprio sull'attaccatura con il busto: l'anello si mette di
   traverso e il pezzo staccato è tutto l'arto con la spalla (un anello si taglia sempre con l'*Incisione*: lo
   *Stampo* attraverserebbe il corpo). Se l'anello non è quello che
   vuoi (es. orizzontale sotto la spalla) premi **Altro orientamento**, oppure clicca un po' più in là: l'anello
   compare subito, prima del taglio. Cliccando su una parte che non è a forma di tubo (una testa di leone, un
   disco in rilievo) l'anello può circondare solo quella sporgenza: guarda sempre l'anello prima di tagliare.
   Sui modelli a maglia, se la superficie di taglio non passa le verifiche, il taglio riprova da solo con
   l'anello spostato di pochi decimi di millimetro (qualche secondo in più).
   **Contorno liscio** (per qualunque forma: bocca, macchia, naso…): premendolo (o, se attivi *contorno
   liscio automatico alla chiusura*, quando chiudi un percorso disegnato a mano) il contorno viene ricostruito con la sua forma generale e proiettato sulla superficie
   *visto di fronte*, come il Cerchio. Sui modelli bitorzoluti (amigurumi, modelli fatti con l'IA) il
   percorso a mano segue ogni bozzetto e diventa seghettato, e il taglio verrebbe rifiutato. L'intensità
   (*leggero* conserva più dettagli, come gli angoli della bocca; *forte* arrotonda di più) si sceglie accanto
   al pulsante **Contorno liscio**. L'automatico è spento: il contorno resta sui punti che scegli. *Annulla punto* torna al percorso
   disegnato. Per gli anelli attorno a braccia o collo non si applica: lì usa *Leviga*.
4. Strumenti del percorso: **Annulla punto**, **Ripeti**, rimuovi ultimo, svuota, **Chiudi percorso** /
   **Riapri**, **Leviga** (addolcisce gli zig-zag), **Ricampiona** (punti equidistanti).
   **raggi X** mostra il percorso anche dietro il modello.
5. **Salva percorso** per riusarlo (anche dopo aver riaperto il progetto): *Percorsi salvati* → Modifica / Elimina.
   **Adatta al bordo**: disegnato un cerchio attorno a un occhio, un naso o un bottone, il contorno si
   aggancia da solo al **solco** o all'attaccatura attorno all'elemento; poi sistemi a mano i punti in
   *Modifica*. Se non trova un bordo netto lo dice e lascia i punti dove sono. **Ruota ↺ / ↻** gira l'ellisse
   di 15°, **Punti** sceglie quanti punti ha il contorno (più punti = più dettaglio da ritoccare).
6. *Taglio* – metodo **Stampo (consigliato)**: il contorno viene estruso come una **formina per biscotti**
   lungo la direzione da cui guardi il modello (anteprima arancione) e il pezzo viene staccato con bordo dritto
   e **fondo piatto**, anche su modelli bitorzoluti. *Direzione*: **Usa la vista attuale** (gira prima la vista
   come vuoi tagliare) oppure **Automatica** (per un contorno disegnato a mano: la vista con cui hai messo i punti, così il
   pezzo è esattamente la zona che hai visto e cliccato; per un anello attorno a un braccio o a una gamba, visto di
   taglio, e per cerchio, ellisse e contorno liscio: perpendicolare al contorno). Le altre parti del modello che lo
   stampo attraversa senza toccare il contorno restano nella parte principale. Regola **Profondità** (quanto
   scende il fondo oltre il punto più profondo del contorno), **Svasatura %** (il fondo si restringe: il
   pezzo si sfila meglio), **Smusso del fondo**, **Smusso del bordo** (una scanalatura a 45° sul bordo visibile,
   larga tanto per lato sul pezzo e sulla sede: nasconde la giunzione; anello rosso nell'anteprima) e **Gioco** (il pezzo resta un po' più piccolo della sede, per
   rimontarlo). Premi **Esegui taglio a stampo**, poi **Crea incastri →** per il perno sul fondo.
   **Smussi col mouse**: con il contorno chiuso tieni premuto **B** (smusso del bordo) o **N** (smusso del
   fondo) e muovi il mouse: verso destra o in su si allarga, verso sinistra o in giù si stringe, con **Shift**
   la regolazione è fine. Accanto al cursore compare il valore (e il massimo possibile in quella zona);
   l'anteprima cambia in tempo reale. Se la bozza era aperta, al rilascio del tasto viene ricalcolata.
   Lo stampo arancione non si vede di serie (copre il contorno): compare mentre tieni premuto **B** o **N**,
   oppure sempre se attivi **mostra lo stampo (arancione)**; mostra solo la parte che **entra** nel modello.
   Il risultato si controlla con **Costruisci bozza**.
   **Più pezzi in una volta** (es. i due occhi e la bocca): nella sezione **Zone da tagliare**, in alto nel
   pannello, con il primo contorno chiuso premi **+ Aggiungi zona**: resta in arancione chiaro e disegni il
   successivo. Ogni zona dell'elenco si può riprendere con **Modifica** o togliere con **Elimina**. Il pulsante
   diventa *Taglia N zone* e stacca tutto in un solo passo (un solo Annulla).
   **Costruisci bozza** calcola il taglio senza applicarlo: vedi i pezzi a colori, sfilati dalla sede, e la
   parte principale grigia; gira la vista per controllare. Nella bozza scegli **Dopo il taglio**:
   **Pezzo libero** (staccato intero, senza incastri) oppure **Perno tondo**, **Perno a D** o **Perno a L**: il
   perno (giallo nella bozza) esce dal fondo del pezzo ed entra nella sede della parte principale; regoli
   diametro (o lato della L), lunghezza nella sede e gioco. A D e a L ne basta uno (il pezzo non gira), i tondi
   sono 1–3 a seconda dello spazio. Poi **Approva** (taglio e perni insieme) oppure **Torna a modificare**
   (qualsiasi modifica al contorno o ai valori annulla la bozza). Se il fondo è troppo piccolo per il perno il
   rapporto lo dice e il pezzo resta libero; i perni si rifiniscono poi con *Incastri*.
   Con una **linea aperta** (non chiusa) che attraversa tutto il modello, lo stampo divide il modello in due
   lati lungo la linea, visto dalla vista attuale. Se il contorno, visto da quella direzione, si incrocia,
   l'errore chiede di girare la vista.
7. Metodo **Incisione** (quello delle versioni precedenti): con il percorso chiuso lascia attive **fondo piatto (per incastri)** e **verifica auto-intersezioni
   (consigliata)** ed **Esegui taglio**. Risultato: 2 solidi chiusi e indipendenti; la parte staccata viene
   selezionata. Con *fondo piatto* la parte staccata (occhio, bocca, naso…) ha il **retro piano**, come un
   tappo: un bordo dritto che scende dal contorno e una faccia piatta dove appoggiare perno o prolungamento.
   Senza, la faccia di taglio segue la curvatura del contorno. Se in quella zona un fondo piatto non è
   possibile (es. anello attorno a un braccio), il taglio usa la superficie normale e lo segnala.

**Consigli**: il percorso deve girare completamente attorno alla zona da staccare e non incrociarsi;
attorno a un foro o a una maniglia (es. un anello) un solo percorso non separa il modello. Percorsi molto
frastagliati vengono rifiutati: usa *Leviga* o *Contorno liscio*, oppure *Cerchio* /
*Adatta a ellisse* per le zone tonde e *Leviga* per gli anelli attorno a braccia e collo.
Attorno a un elemento in rilievo circondato da un solco (es. l'occhio di un amigurumi) la superficie di
taglio viene fatta scendere in automatico dentro il pezzo, così l'elemento si stacca con una base a
calotta (il rapporto indica di quanti millimetri). Il messaggio d'errore indica sempre il motivo.

---

## 8. Incastri

Aggiunge perni e sedi sulle facce di taglio per riassemblare le parti stampate.

1. Il modo più rapido: subito dopo un taglio premi **Crea incastri →** nel rapporto del taglio. In alternativa
   seleziona **una parte tagliata** (la parte compagna viene trovata da sola) oppure le due parti con
   Shift/⌘ + clic, e scegli **Incastri**. I perni sono già proposti: **perpendicolari alla faccia di taglio**
   (il pannello indica l'orientamento, es. *asse orizzontale, X* per un taglio verticale).
   **Inverti A / B** scambia le parti (A riceve il perno, B la sede); nella scena le etichette
   **A · perno** e **B · sede** indicano quale parte è quale: stanno appena fuori dal pezzo, collegate a
   lui da una linea dello stesso colore, così non coprono mai i pezzi piccoli.
2. *Tipo*:
   - **Forma**: perno cilindrico, perno conico, perno rettangolare, **perno a D** (cilindro con un lato
     piatto: il pezzo non può ruotare; *Rotazione* orienta il lato piatto), **perno a L** (sezione a L, anche lui non
     ruota; *Lato della L* ne fissa la misura), personalizzato (poligono a N lati) oppure
     **prolungamento del pezzo tagliato**: il pezzo staccato (es. l'occhio di un amigurumi) continua dentro
     l'altra parte con la **forma del suo contorno** sulla faccia di taglio, restringendosi verso la punta; la
     sede ha la stessa forma con il gioco. Il perno viene messo da solo sul pezzo più piccolo; regoli
     **Lunghezza oltre il taglio** (oltre il punto più profondo della faccia), **Rientro dal bordo** (lascia un
     bordo d'appoggio attorno al prolungamento), *Restringimento in punta* e le tolleranze. Niente maniglie né
     posizioni: c'è un solo prolungamento, centrato sulla faccia;
   - **Incastro**: *maschio su A / femmina su B* (perno unito ad A), *maschio su B / femmina su A* (perno
     unito a B: etichette, anteprima e maniglie si aggiornano da soli) oppure *perno separato* (sedi su
     entrambe le parti e perni come componenti da stampare a parte). Se la coppia ha già incastri,
     cambiando tipo vengono eliminati (Annulla li ripristina) e i nuovi perni vengono riproposti con le
     stesse dimensioni: controllali e premi **Crea incastri**.
3. *Dimensioni (mm)*: diametro (o larghezza × profondità, lati), *Altezza (in B)*, *Radice in A* /
   *Profondità in A*, *Smusso*. **Restringimento in punta (%)** (cilindro, rettangolo, poligono; predefinito 15%):
   il perno è pieno alla base e si restringe verso la fine dell'altezza a partire da **Inizio restringimento
   (% altezza)** (predefinito 50%), così entra più facilmente; 0% = perno dritto. La sede segue lo stesso
   profilo con il gioco radiale. Nella scena puoi anche **trascinare le maniglie arancioni** sui perni per
   allargarli o restringerli in tempo reale (la misura compare accanto alla maniglia).
4. *Tolleranze (mm)*: **Gioco radiale** e **Gioco in profondità**. *Suggerimento resina* (0,10 / 0,20) e
   *Suggerimento FDM* (0,20 / 0,40) sono **valori iniziali indicativi**: verificali con una stampa di prova del tuo materiale.
5. *Posizione e orientamento*:
   - **Numero**: *auto* (1–3 in base alla lunghezza della faccia) oppure un numero a scelta;
   - **Allineamento**: *lungo il lato più lungo della faccia* (predefinito), *orizzontale (affiancati)* o
     *verticale (uno sopra l'altro)*, riferiti alla scena (Z in alto);
   - *Distanza dai bordi*; **Posiziona automaticamente** ricalcola la proposta, scartando i punti in cui la
     sede o la radice del perno uscirebbero dal pezzo (parti sottili, facce curve). Se nessun punto va bene,
     un avviso chiede di ridurre altezza, radice o diametro;
   - **Aggiungi con clic** (B viene nascosta: clicca sulla faccia tagliata di A). Nell'elenco, *la sede esce
     dal pezzo* segnala le posizioni che verrebbero rifiutate;
   - Asse: normale della faccia di taglio o personalizzato. Per ogni incastro: **Duplica** (aggiunge una copia
     accanto, sulla faccia), **Sposta** (B viene nascosta: fai clic sul nuovo punto della faccia di A) e
     **Rimuovi**; **Svuota** li toglie tutti.
6. *Anteprima* e **Vista esplosa** per controllare; poi **Crea incastri**.

Gli incastri non validi non vengono creati: sede che sfonda la parete, perno troppo vicino al bordo,
interferenza fra incastri. Selezionando di nuovo le parti puoi modificarli (**Aggiorna incastri**) o **Elimina incastri**.

---

## 9. Colori, materiali e stampa multicolore

- Colore del componente: quadratino nell'elenco o campo *Colore* nelle Proprietà.
- All'esportazione 3MF ogni componente porta nome e colore come materiale; i gruppi diventano oggetti con più parti.

### Filamenti
I colori per lo slicer sono **filamenti numerati**: il numero è quello dell'estrusore o dello slot AMS
(1 = primo). L'elenco si vede nello strumento **Colora**: clic su un filamento per sceglierlo, clic sul
quadratino per cambiarne il colore, nome modificabile; **+ Filamento** / **− Ultimo** (solo se non è usato).
Ogni componente può avere un **filamento base** (*Filamento base* nello strumento Colora): i triangoli non
dipinti usano quello. Cambiando il colore di un filamento cambiano tutti i componenti e le zone che lo usano.
Nell'elenco dei componenti il numero accanto al nome è il filamento base; ◆ indica triangoli colorati.

### Strumento Colora
Tasto sinistro = colora, destro = ruota la vista, Shift + destro = sposta.

| Modalità | Cosa fa |
|---|---|
| **Riempimento** | colora la zona collegata al punto cliccato e si ferma agli **spigoli** più acuti dell'angolo scelto (cursore, predefinito 30°) e dove inizia **un altro colore**. *Segui la superficie* confronta ogni triangolo con il vicino (segue le curve fino a uno spigolo); *Solo facce simili* confronta con il triangolo cliccato (solo facce orientate come quella). **Intero guscio** colora tutta la parte collegata. |
| **Pennello** | colora i triangoli entro il raggio (mm) mentre trascini; solo le facce rivolte verso di te |
| **Triangolo** | un triangolo alla volta |
| **Gomma** | riporta le zone al filamento base |

*Cancella colori* toglie la pittura dal componente; *Colora il resto* assegna il filamento attivo ai
triangoli non dipinti. Ogni clic o pennellata è un passo della cronologia (**Ctrl/⌘ + Z** annulla).

Il riempimento riconosce le parti **separate da spigoli** (scritte in rilievo, pannelli, bordi, facce di un
oggetto squadrato). Su superfici **lisce** senza spigoli (es. un volto o una sfera) si estende finché trova
uno spigolo o un altro colore: delimita prima la zona con il **pennello** e poi riempi, oppure usa
*Solo facce simili* con un angolo piccolo. I confini seguono i triangoli: su modelli con pochi triangoli
risultano a scalini.

### Colori dagli slicer
All'importazione di un 3MF vengono letti: la **pittura multicolore** di Bambu Studio / OrcaSlicer e di
PrusaSlicer, l'**estrusore per oggetto e per parte**, i **colori dei filamenti** del progetto e i colori per
triangolo della specifica 3MF.

Negli slicer si può dipingere anche solo una parte di un triangolo. Di predefinito VibeCut dà a quel
triangolo il **colore prevalente** e la geometria resta quella del file. Con *3MF degli slicer: suddividi i
triangoli dipinti in parte* (pannello Strumenti → Importazione, prima di importare) i triangoli vengono
invece divisi per seguire i confini con precisione: il modello può avere molti più triangoli, anche
minuscoli, e il **taglio lungo la superficie può essere rifiutato**. Usa l'opzione solo se ti serve.
I filamenti del file si aggiungono a quelli del progetto: stesso colore = stesso filamento.

### Verso lo slicer
Esporta in **3MF** con *Colori e materiali* attivo: ogni triangolo porta il numero del filamento nei formati
di Bambu Studio / OrcaSlicer e PrusaSlicer. Nello slicer configura **almeno tanti filamenti quanti ne usa il
modello** e assegna i colori agli slot (il 3MF porta i colori come materiali). In **OBJ** i colori diventano
un materiale per filamento (file MTL). L'**STL non conserva i colori**.

I colori seguono le operazioni: tagli, scala, riparazioni e incastri conservano i colori delle superfici;
le facce nuove (faccia di taglio, sedi degli incastri) usano il filamento base.

---

## 10. Esportare per la stampa

**Esporta** (Ctrl/⌘ + E):

| Opzione | Scelte |
|---|---|
| Formato | **3MF** (consigliato: nomi, colori, gruppi, unità in mm, colori per lo slicer) · **STL** (solo geometria) · **OBJ** (+ file MTL con i colori e un materiale per filamento, in ZIP) |
| Contenuto | modello completo (componenti visibili) o componenti selezionati |
| File | un unico file o un file per componente (archivio ZIP) |
| Posizione | mantieni le posizioni della scena, oppure **appoggia sul piano** (Z = 0) con centratura sul piatto (predefinito 128 × 128 mm, piatti da 256 mm come Bambu Lab X1/P1/A1) |
| Verifica | esporta solo geometrie chiuse e verificate (blocca), oppure esporta comunque con avviso |
| Colori e materiali | inclusi quando il formato li supporta |

Il file viene creato nel browser e scaricato. **Bambu Studio / OrcaSlicer / PrusaSlicer**: il 3MF si apre con
nomi e parti dei gruppi. Se hai usato i filamenti (strumento Colora o filamento base dei componenti), ogni
triangolo è già assegnato al suo filamento; altrimenti assegna tu il filamento a ogni oggetto nello slicer.

---

## 11. Progetti, salvataggio e cronologia

- **Progetti** (barra superiore): **Salva progetto** / **Salva** / **Salva come nuovo**, e l'elenco dei
  progetti salvati con **Apri**, **Rinomina**, **Elimina**. **Ctrl/⌘ + S** salva rapidamente.
- Un progetto contiene tutto: modelli originali e lavorati, componenti, colori, gruppi, tagli, percorsi,
  incastri, riparazioni, impostazioni e la **cronologia completa**.
- I progetti sono salvati **solo in questo browser** su questo computer. Cancellare i dati di navigazione
  del sito li elimina; da un altro computer o browser non sono visibili. Per portare un lavoro altrove, esportalo.
- **Salvataggio automatico**: dopo ogni modifica. Se il browser si chiude o la pagina si ricarica con
  modifiche non salvate, alla riapertura VibeCut propone **Ripristina** o **Scarta**. Chiudendo la pagina con modifiche non salvate il browser chiede conferma.
- **Annulla / Ripeti** e pannello **Cronologia**: elenco di tutte le operazioni; un clic riporta il lavoro a
  quello stato (gli stati successivi restano disponibili finché non fai una nuova modifica). Fino a 100 stati.

---

## 12. Informazioni e aggiornamenti

Il pulsante **ⓘ** mostra la versione dell'applicazione e del server.

Quando viene pubblicata una nuova versione, nella barra superiore compare la notifica arancione
**"Aggiornamento X.Y.Z disponibile"** (il server controlla GitHub ogni 6 ore). Cliccandola si apre la
finestra ⓘ:

1. l'**amministratore** accede con la propria password;
2. nella sezione *Aggiornamenti da GitHub* legge le **note di rilascio** di ogni versione disponibile
   (e può aprirle su GitHub);
3. preme **Scarica e installa la X.Y.Z**: il server scarica e verifica i pacchetti, poi li installa uno
   dopo l'altro; la finestra mostra l'avanzamento (download, poi installazione 1/2, 2/2…);
4. al termine preme **Ricarica** nell'avviso giallo per usare la nuova versione (salvare prima il progetto se ci sono modifiche).

Prima di ogni passo viene fatto un backup; se qualcosa va storto il server torna da solo alla versione
precedente. *Torna alla versione precedente* annulla l'ultimo aggiornamento. *Controlla ora* verifica
subito se ci sono novità. *Installazione manuale* serve solo per caricare un pacchetto ricevuto a parte.
I progetti salvati nel browser non sono toccati dagli aggiornamenti.

---

## 13. Problemi comuni

| Problema | Soluzione |
|---|---|
| La pagina non si apre scrivendo solo l'indirizzo IP | scrivi l'indirizzo completo con **http://** davanti (il browser prova https) |
| Il modello è minuscolo o enorme | unità sbagliata: *Trasforma* → Converti unità della geometria in mm, oppure reimporta scegliendo l'unità |
| "Il modello non è un solido chiuso e manifold" | *Analisi e riparazione* → Riparazione automatica; se non basta, Ricostruzione volumetrica |
| Taglio attorno a naso e bocca (musetto) rifiutato | il percorso a mano corre sopra le incisioni della bocca: usa *Adatta a ellisse* o *Cerchio* e allarga la forma appena fuori dalle incisioni |
| Incisione attorno al braccio: viene estratta solo la parte esterna e il braccio resta attaccato | il contorno non gira davvero attorno al braccio (un punto sul lato interno è finito sul busto o su un'altra parte): usa la modalità **Anello** e clicca sul braccio o sull'attaccatura della spalla |
| Il taglio lungo la superficie viene rifiutato | il percorso non circonda tutta la zona, si incrocia o è troppo frastagliato: chiudilo bene, usa *Leviga*; per occhi e zone tonde usa *Cerchio* (contorno liscio) e prova un diametro un po' più grande, appena fuori dal solco |
| "Le due parti non condividono una faccia di taglio" | per gli incastri seleziona due parti ottenute dallo stesso taglio |
| Incastro rifiutato ("la sede esce dalla parte") | usa **Posiziona automaticamente** (scarta i punti che escono), oppure riduci altezza, radice o diametro |
| I perni non sono disposti come vorrei | *Allineamento*: orizzontale (affiancati) o verticale (uno sopra l'altro); oppure *Aggiungi con clic* |
| Il riempimento colora troppo | la superficie è liscia senza spigoli: riduci l'angolo, usa *Solo facce simili* o delimita la zona col pennello |
| Taglio lungo la superficie rifiutato su un 3MF colorato in uno slicer | reimporta il file con *suddividi i triangoli dipinti in parte* **disattivato** (predefinito) |
| Nello slicer manca un colore | configura nello slicer almeno tanti filamenti quanti ne usa il modello |
| L'esportazione è bloccata | un componente non è chiuso: riparalo, oppure scegli "esporta comunque, con avviso" |
| Lo slicer dice che l'oggetto è fuori dal piatto o sotto il piano | esporta con **appoggia sul piano** e centra sul piatto della tua stampante |
| Modelli molto grandi lenti | nascondi i componenti che non servono, usa la modalità Solido, chiudi altre schede pesanti |
