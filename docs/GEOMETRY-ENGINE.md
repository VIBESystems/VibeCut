# VibeCut – Motore geometrico (Fase 0)

Documento tecnico degli algoritmi del taglio lungo un percorso disegnato sulla superficie.
Codice: `src/engine/` (indipendente da React e dal rendering; usa three/three-mesh-bvh solo per BVH).

## 1. Problema

Input: mesh triangolare chiusa (STL) e un percorso chiuso disegnato dall'utente **sulla superficie**.
Output: due solidi **indipendenti, chiusi, orientati e 2-manifold** la cui unione è il solido originale,
separati da una superficie di taglio **non necessariamente planare** che ha come bordo il percorso.

Un taglio con piano non basta: un piano attorno alla spalla taglierebbe anche il torso o il collo.
Un'operazione booleana con un "utensile" solido richiederebbe di costruire un volume che racchiuda
l'intero braccio senza toccare il resto del corpo, cosa non garantibile su pose arbitrarie.

## 2. Strategia scelta: "incisione + chiusura" (topologica, esatta)

1. **Incisione** – il percorso diventa un ciclo di *spigoli reali* della mesh.
2. **Separazione** – rimuovendo (logicamente) quegli spigoli, la superficie si divide in due regioni.
3. **Superficie di taglio (cap)** – membrana triangolata che ha esattamente il ciclo come bordo.
4. **Assemblaggio** – parte A = regione A + cap; parte B = regione B + cap con orientamento invertito.
5. **Verifica** – topologia, Manifold-3D, auto-intersezioni, contenimento del cap, coerenza dei volumi.

Proprietà garantite **per costruzione**:
- la superficie originale non viene deformata (si aggiungono solo vertici che giacciono sulle facce originali);
- le due parti condividono gli stessi identici vertici sul taglio → combaciano senza gap né sovrapposizioni;
- ogni spigolo del contorno ha esattamente 2 facce in ciascuna parte (una della regione, una del cap).

Proprietà **non garantite per costruzione** e quindi **verificate** a posteriori:
- che il cap non attraversi la superficie altrove (auto-intersezioni, §6.3);
- che il cap stia dentro il solido (contenimento, §6.4).

## 3. Incisione del percorso (`embedPath.ts`, `dynamicMesh.ts`)

`DynamicMesh` mantiene posizioni, triangoli e adiacenza vertice→facce, con due operazioni che preservano
l'orientamento: `splitEdge` (1 spigolo → 2, le due facce adiacenti → 4) e `splitFace` (1 → 3).

1. **Punti di controllo** → vertici: ogni punto (posizione + faccia originale) viene inserito nella faccia
   corrente che deriva da quella originale (`faceOrigin` + elenco figli), con *snap* a vertice/spigolo se
   entro il 2 % dello spigolo più lungo del triangolo (evita triangoli degeneri).
2. **Tratto u→w – "plane walk"**: piano Π che contiene u, w e la normale media della superficie in u e w
   (normale di Π = (w−u) × n̄). La curva Π ∩ superficie è la *sezione normale* tra i due punti: aderisce
   alla superficie e su una superficie liscia approssima la geodetica per tratti brevi. Si cammina sul
   ventaglio del vertice corrente scegliendo lo spigolo opposto attraversato da Π con il massimo
   avanzamento lungo la corda u→w; lo spigolo viene diviso nel punto d'intersezione esatto.
   - attraversamento a < 0,1 % da un vertice → si usa il vertice (scostamento trascurabile);
   - se si supera w senza raggiungerlo, o non esistono candidati → il tratto fallisce;
   - se il tratto toccherebbe un vertice/spigolo già del percorso → fallisce (vedi auto-intersezioni).
3. **Fallback**: percorso minimo sugli spigoli esistenti (Dijkstra) evitando i vertici già usati.
   I tratti in fallback sono **contati nel rapporto** (in tutti i test: 0).
4. **Controlli**: vertici ripetuti nel ciclo → `PATH_SELF_INTERSECTION`; ogni coppia consecutiva deve
   essere uno spigolo reale (controllo interno).

### Gestione dei casi problematici
| Caso | Comportamento |
|---|---|
| Punti in triangoli diversi / lontani | densificazione a monte (§4) + plane walk faccia per faccia |
| Discontinuità (tratto attraverso una piega) | plane walk fallisce → Dijkstra (contato) |
| Percorso che si incrocia | rilevato: vertice/spigolo già nel ciclo → errore esplicito |
| Percorso che non separa (attorno a un foro) | rilevato in §5 → `LOOP_NOT_SEPARATING` |
| Contorno troppo contorto | rilevato in §6 → `CAP_PROJECTION_NOT_SIMPLE` |
| Mesh non-manifold lungo il percorso | `INPUT_INVALID` con posizione |

## 4. Percorso lato interfaccia (`src/path/`)

- **Raycast** sul BVH (three-mesh-bvh) → posizione 3D + indice faccia. Il percorso è sempre un elenco di
  punti di superficie, mai coordinate di schermo.
- **Densificazione** (`densifyPath`): ogni tratto più lungo di 1,5× lo spigolo medio viene suddiviso
  ricorsivamente proiettando il punto medio sulla superficie (closest point su BVH). È la polilinea mostrata
  in anteprima ed **esattamente** quella inviata al motore.
- **Levigatura** (`smoothPath`): Taubin λ/μ (0,5 / −0,53) + riproiezione; non restringe l'anello come il
  laplaciano semplice. **Ricampionamento** (`resamplePath`) a passo costante.
- **Forme** (`pathShapes.ts`, dalla 1.5.0): cerchio/ellisse definiti in un piano (centro, normale, assi,
  semiassi) e proiettati sulla superficie lungo ±normale (punto più vicino al piano sulla retta). Il piano
  del cerchio si adatta alla superficie (PCA dell'anello proiettato, 3 iterazioni); `fitShape` ricava
  cerchio/ellisse da un percorso chiuso (piano dei minimi quadrati, assi dalla covarianza dei punti
  ricampionati a passo costante: semiasse ≈ √(2·varianza)).
- **Contorno liscio** (`smoothContour`, dalla 1.8.0): su superfici bitorzolute (punti d'uncinetto, rumore dei
  modelli generati con l'IA) il "punto più vicino" della densificazione salta di lato a ogni bozzetto e il
  contorno diventa una seghettatura che il taglio rifiuta (auto-intersezioni). Un percorso chiuso viene
  ricampionato (512 punti), portato nel suo piano dei minimi quadrati (normale verso l'osservatore), filtrato
  con Fourier sulla curva chiusa x + iy (restano 8 / 16 / 32 armoniche: forte / medio / leggero) e riproiettato
  lungo la normale (raycast ±n, solo facce rivolte verso n, entro una tolleranza dal piano). Rifiutato (null)
  se la curva 2D non è semplice o un punto non trova la superficie: es. un anello attorno a un braccio.
  Per i contorni proiettati (forme e contorno liscio) anche `densifyPath` proietta i punti medi lungo la stessa
  direzione (parametro `along`) invece del punto più vicino. Test: testa a punti d'uncinetto, percorso a mano
  con tremolio ±10%: svolta totale 98,9 → 11,2 rad (2π = 6,3), taglio rifiutato → riuscito.

## 5. Separazione (`cutEngine.ts`)

Flood fill sulle facce attraverso gli spigoli non appartenenti al ciclo. Per ogni spigolo del ciclo si
verifica che abbia esattamente 2 facce, che stiano in regioni diverse, e che la coppia (regione sinistra,
regione destra) sia la stessa lungo tutto il ciclo. Gusci non toccati dal percorso → assegnati alla parte
più grande e segnalati.

## 6. Superficie di taglio (`capSurface.ts`)

1. **Piano di riferimento**: normale di Newell del contorno (vettore area, robusta per curve chiuse non
   planari); se la proiezione non è semplice si riprova con la normale PCA.
2. **Test poligono semplice** sulla proiezione (sweep per bounding box + test segmento-segmento).
   È la condizione che rende il cap un *grafico di altezza* sul piano → il cap non può auto-intersecarsi.
3. **Triangolazione 2D**: earcut, poi raffinamento: split degli spigoli interni > 1,5 h (h = spigolo medio
   del modello) + **flip di Delaunay vincolato** (gli spigoli di bordo non vengono mai toccati) + smoothing
   2D con rifiuto delle mosse che ribaltano triangoli.
4. **Sollevamento armonico**: per i vertici interni l'altezza sul piano risolve Δh = 0 (Gauss-Seidel con
   sovra-rilassamento ω = 1,8) con condizioni al bordo date dalle altezze reali del contorno.
   Risultato: membrana liscia che segue il contorno irregolare (es. T2: contorno non planare di 5 mm).
5. **Orientamento**: il cap della parte A deve contenere lo spigolo loop[1]→loop[0] (opposto a quello
   presente nella regione A); la parte B usa il cap invertito.

## 7. Verifiche (`meshValidation.ts`, `selfIntersection.ts`, `containment.ts`, `manifoldAdapter.ts`)

1. **Topologia** (nostro codice, CSR dei semi-spigoli): bordi aperti, spigoli non-manifold (>2 facce),
   spigoli con orientamento incoerente, vertici non-manifold (ventaglio non connesso), componenti
   (union-find), caratteristica di Eulero e genere, volume con segno (>0 = normali verso l'esterno),
   area, triangoli degeneri.
2. **Manifold-3D**: costruzione `new Manifold(mesh)` → lancia "Not manifold" se la mesh non è un 2-manifold
   chiuso orientato; fornisce volume, genere e componenti calcolati in modo indipendente.
3. **Auto-intersezioni**: `bvhcast` del BVH della parte con sé stesso; test triangolo-triangolo esclusi i
   triangoli che condividono un vertice; conteggio separato delle coppie che coinvolgono il cap.
   > Manifold-3D **accetta** mesh auto-intersecanti (verificato nel test V0): questo controllo è necessario.
4. **Contenimento del cap**: centroidi dei triangoli interni del cap testati contro il solido originale
   (parità del numero di intersezioni su 3 direzioni, voto a maggioranza, deduplicazione degli hit
   coincidenti su spigoli condivisi).
5. **Coerenza dei volumi** V(A)+V(B)=V(originale): è un controllo **algebrico** di assemblaggio e
   orientamento (il cap compare con segni opposti e si annulla), **non** prova da solo la correttezza
   geometrica del taglio — per questo esiste il punto 4.

Il verdetto è valido solo se **tutte** le condizioni sono vere; ogni condizione è elencata nel rapporto.

## 8. Complessità e prestazioni (MacBook, Node 25, singolo thread)

| Fase | 75k triangoli | 590k triangoli |
|---|---|---|
| Analisi input | ~150 ms | ~1,05 s |
| Incisione | 3–12 ms | 16–17 ms |
| Separazione | 23–92 ms | 180–260 ms |
| Cap | 70–115 ms | 230–520 ms |
| Verifiche (incl. auto-intersezioni) | ~620 ms | ~4,5–5 s |
| **Totale** | **~0,9–1,0 s** | **~6,2–6,9 s** |

L'incisione è locale (proporzionale alla lunghezza del percorso). Il costo dominante sono le verifiche
globali, che nell'interfaccia sono disattivabili (auto-intersezioni) e girano nel worker.

## 9. Limitazioni note del metodo

- Il cap è un **grafico di altezza** su un piano: contorni la cui proiezione non è un poligono semplice
  (es. anello molto "a sella" o avvolto a spirale) vengono **rifiutati**, non tagliati in modo errato.
- La membrana armonica è la superficie "più tesa" compatibile col contorno: in zone molto concave potrebbe
  uscire dal solido → **rilevato** dal contenimento/auto-intersezioni; dalla 1.5.0 corretto in parte con la
  *membrana affondata* (vedi "Aggiornamenti", 1.5.0).
- Il plane walk segue la sezione normale, non la geodetica esatta; con punti di controllo densi la
  differenza è trascurabile, con clic molto distanti il percorso reale può differire da quello "atteso".
- Il test di auto-intersezione non controlla coppie di triangoli adiacenti (che condividono un vertice).
- Richiede un input **chiuso e manifold** lungo il percorso; la riparazione mesh non è in Fase 0.

## Aggiornamenti successivi alla Fase 0

### Fase 5 – integrazione nel prodotto (dettagli in `PHASE-5-REPORT.md`)
- **Candidati multipli per la superficie di taglio** (`cutEngine.ts`): si prova prima il metodo validato
  (normale di Newell, poi PCA); se la superficie non supera le verifiche si provano la normale media
  della superficie attorno al percorso, la PCA e una normale combinata. Sui casi della Fase 0 il primo
  candidato riesce sempre: risultati identici.
- **Corde vietate** (`capSurface.ts`, opzione `forbiddenChord`): se due vertici non consecutivi del
  contorno sono già collegati da uno spigolo della mesh, la superficie di taglio non può creare la
  stessa corda (spigolo non-manifold): tali corde vengono suddivise e mai ricreate dai flip di Delaunay.
- `createInsideTester` (`containment.ts`) riutilizzabile; deduplicazione delle intersezioni sugli spigoli condivisi.

### 1.5.0 – zone incavate e mesh molto dense (caso reale: occhio di un amigurumi generato con Meshy, 3,2 M triangoli)
**Necessità documentata**: l'occhio è una cupola in rilievo circondata da un solco profondo ~0,4 mm sotto il
contorno; la membrana armonica (quasi piatta per un cerchio) passava nel solco, cioè nel vuoto (4217/11878
punti fuori) con qualsiasi contorno, liscio o frastagliato. Modifiche, entrambe **aggiuntive**:
- **Membrana affondata** (`capSurface.ts`, opzione `sag`; `cutEngine.ts`): se TUTTI i candidati esistenti
  falliscono il contenimento, si provano membrane spostate verso l'interno (opposto alla normale media della
  superficie lungo il contorno) di 0,1 / 0,2 / 0,35 / 0,5 / 0,75 / 1 × il raggio equivalente del contorno
  (perimetro / 2π), con profilo √φ, dove φ risolve Δφ = −1 con φ = 0 sul contorno (Gauss-Seidel come
  l'armonica): tangente verticale sul contorno (entra subito nel solido anche se il contorno corre sulla
  parete di un solco), piatta al centro. Si sceglie la prima interna al solido. I tagli che riuscivano prima
  non cambiano (stessi candidati, nello stesso ordine). Profili provati sull'occhio reale: lineare (φ) e φ^0,8
  non arrivano mai a 0 punti esterni; φ^0,5 riesce a 1,76 mm.
- **Contatti sul contorno** (`selfIntersection.ts`, predicato facoltativo `contact`; `cutEngine.ts`): sulle
  mesh molto dense l'incisione crea vertici del contorno a 1–2 µm l'uno dall'altro e i triangoli del cap che
  partono da lì "toccano" triangoli del modello vicini (vertici a 0,1–10 µm) senza condividerne i vertici:
  4 coppie sull'occhio, nessuna altrove. Una coppia (cap, modello) è un **contatto** se un vertice del cap
  che sta sul contorno dista meno di min(0,05 mm; ¼ dello spigolo medio) da un vertice dell'altro
  triangolo: viene segnalata tra gli avvisi e non blocca il taglio. Le intersezioni vere restano bloccanti
  (lo zig-zag della Fase 5 è ancora rifiutato).
- Effetto sui test esistenti: tutti superati; nel campione di 40 anelli casuali un anello prima rifiutato
  ora produce due solidi che superano tutte le verifiche (38 validi invece di 37).
- Test: `test:surfacecut` (cerchio sulla testa, adattamento da un percorso frastagliato, sfera con solco
  attorno a un "occhio" → membrana affondata con tutte le verifiche).

### 1.7.0 – fondo piatto (superficie di taglio a "tappo")
**Necessità documentata**: per occhi, bocca, naso tagliati con il cerchio la membrana (armonica o affondata)
segue la curvatura del contorno: la faccia della parte staccata non è piana, il perno non ha un appoggio
piatto e il prolungamento a volte non si adatta. Modifica **aggiuntiva e facoltativa** (`CutOptions.flatCap`,
richiesta `surfaceCut.flatBottom`; senza l'opzione i candidati e il risultato sono identici a prima):
- `capSurface.ts`, opzione `flat: { direction, offset }`: stessa triangolazione 2D; tutti i vertici interni
  vanno su un piano perpendicolare alla normale di proiezione, `offset` mm oltre il vertice del contorno più
  interno lungo `direction`. Il cap diventa una parete stretta (larga circa un lato, dal contorno al piano) e
  una faccia piana. Resta un grafico d'altezza sul piano di proiezione → nessuna auto-intersezione del cap.
- `cutEngine.ts`: con `flatCap` si provano PRIMA i candidati piatti (normale di Newell e normale della
  superficie; offset = max(k × raggio equivalente, ¼ dello spigolo medio), k = 0,04 … 1), poi i candidati
  normali come ripiego, con avviso. Applicato solo a contorni "a disco": coerenza delle normali lungo il
  contorno |Σn| / Σ|n| > 0,5 (un anello attorno a un arto ha coerenza bassa → avviso, membrana normale).
  Il contenimento per i candidati piatti testa anche un punto a ¾ di ogni triangolo di parete (i triangoli che
  toccano il contorno sono altrimenti esclusi). `report.flatCap = { requested, applied, offset }`.
- `surfaceCutOps.ts`: se il taglio piatto non supera le verifiche (es. parete che attraversa la superficie),
  si ripete con la superficie normale e un avviso.
- Test: `test:surfacecut` (cerchio sulla testa: 78% dell'area della faccia su un piano, membrana 0%; sfera con
  solco; anello sulla spalla → ripiego; 30 cerchi casuali: con il fondo piatto 25 validi, con la membrana 21,
  nessun caso valido con la membrana e rifiutato col fondo piatto), `test:connectors` (prolungamento
  sull'occhio con fondo piatto).

### 1.9.0 – taglio a stampo (`moldCut.ts`) e Adatta al bordo
**Necessità documentata**: sui modelli bitorzoluti (amigurumi, modelli generati con l'IA) l'incisione segue
la superficie e il contorno resta imperfetto; il taglio di tipo "formina" usato da altri programmi produce
pareti dritte e fondo piatto per costruzione. È un **modulo nuovo**: il motore della Fase 0 non cambia.
- `moldFrame`: il contorno (punti di superficie) viene proiettato sul piano ⟂ alla direzione `d`, semplificato
  e orientato in senso antiorario; se la proiezione si auto-interseca → errore "gira la vista".
- `buildMoldMesh`: loft di sezioni del poligono lungo `d`: dalla quota davanti al modello fino al punto più
  profondo del contorno pareti dritte, poi `depth` mm con svasatura (offset a spigoli vivi fino a `taper`% del
  raggio equivalente, ripiego in scala attorno al baricentro) e smusso del fondo (5 sezioni a quarto di cerchio).
  Tappi con earcut; orientamento corretto dal segno del volume.
- `moldCut` (contorno chiuso): pezzo = modello ∩ stampo ristretto del `gap` (solo le pareti); resto =
  modello − stampo. Il fondo dello stampo è la faccia di taglio (`CutFace` piana, normale dalla sede al pezzo)
  per gli incastri. Linea aperta: la linea è prolungata oltre gli estremi e chiusa con un rettangolo lontano da
  un lato; le due parti sono decomposte in gusci, frammenti microscopici scartati.
- Verifiche: parti chiuse e manifold (`diagnoseMesh`), pezzo/resto non vuoti, avviso se il pezzo ha più gusci.
- Più contorni (`moldCutOps`, richiesta `more`): ogni contorno chiuso viene tagliato in sequenza sulla parte che
  resta (pezzo_i = resto_{i−1} ∩ stampo_i ristretto, resto_i = resto_{i−1} − stampo_i); un errore indica il
  contorno ("Contorno 2: …"). Parti: pezzi 1…n, poi la parte principale; una faccia di taglio per pezzo.
- `pathShapes.snapToRim(points, n, q)` (**Adatta al bordo**): per ogni punto 48 campioni radiali (0,6–1,5 ρ)
  dell'altezza lungo n (raycast, solo facce rivolte verso n), media mobile a 3; si sceglie il fondo della valle
  più profonda (minimo tolta la pendenza generale, profondità rispetto ai massimi ai lati), altrimenti il
  massimo della derivata seconda (attaccatura concava); mediana circolare su 5 punti. Nessun bordo → punti fermi.
- Test `test:moldcut`: occhio con gioco/svasatura/smusso, contorno seghettato su testa a punti d'uncinetto,
  linea aperta sul manichino, contorno a 8 → errore, incastro sul fondo, Adatta al bordo (solco r 3,2 mm:
  da 2,4 → 2,96 e da 4,3 → 3,16; sfera liscia 0 punti spostati).

### 1.10.0 – smusso del bordo visibile e anteprima dello stampo (`moldCut.ts`)
**Necessità documentata**: l'utente vuole smussare anche lo spigolo visibile tra pezzo e sede, e vedere
l'anteprima solo dove lo stampo entra nel modello. Modulo della 1.9.0; il motore della Fase 0 non cambia.
- `MoldFrame.hs`: profondità di ogni punto del poligono (stesso ordine, anche dopo semplificazione e inversione).
- `inset(poly, off)`: con `off < 0` sposta verso l'esterno (prima un offset non positivo restituiva il poligono).
- `buildEdgeGroove` (`MoldCutParams.edgeBevel`, facoltativo, assente = 0): anello chiuso a sezione triangolare;
  per ogni punto del contorno alla sua profondità h: esterno a 2c e interno a 2c alla quota h − c, contorno alla
  quota h + c → scanalatura a 45° larga c per lato sulla superficie. Pezzo e resto: `− anello`.
  c = min(edgeBevel, ¼ rEq, 0,6 · (hMax + depth − hMin)) (`edgeBevelSize`); offset non semplici → errore.
- Volumi: `removedByEdge` = (pezzo + resto prima dello smusso) − (pezzo + resto dopo); `removedByGap` invariato.
- `buildMoldPreview`: solo per l'interfaccia, senza tappo esterno, prima sezione per punto alla quota h (sulla
  superficie): l'anteprima non sporge dal modello. `effectiveBevels` = smussi dopo i limiti (etichetta del mouse).
- Test `test:moldcut`: smusso 0,5 mm su un occhio r 4 → tolto da pezzo e sede (~5,8 mm³, atteso ~6,3),
  bilancio modello = parti + gioco + smusso, smusso 50 mm limitato senza errori.

**Semplificazione** (`repairOps`, `repair: 'simplify'`): `MeshoptSimplifier.simplify` (meshoptimizer, MIT) dopo
la saldatura dei vertici, compattazione, poi la pipeline di riparazione automatica; colori dipinti trasferiti
per vicinanza (tolleranza 2%). Test: manichino 75 098 → 18 774 triangoli, volume −0,23%, scostamento ≈ 0,04 mm.

**Perno a D** (`connectors.ts`, `shape: 'dkey'`): sezione = cerchio ∩ semipiano a `DKEY_CUT` = ½ raggio nominale
dal bordo (il gioco sposta anche il lato piatto), estrusione con scala per la rastremazione.

**Perno a L** (1.11.0, `shape: 'lkey'`): sezione = quadrato di lato `diameter` con le braccia spesse
`LKEY_ARM` = 0,4·lato (`lkeyRing(h, t, g)`: esagono antiorario, offset esatto `g` a spigoli vivi, stellato
rispetto al vertice esterno). Ogni tratto (smussi, rastremazione) è un loft tra gli anelli esatti alle due
quote, costruito come mesh Manifold: gioco costante su tutta l'altezza. Test: sede = ((2h+2g)² − (2h−t)²)·(h+tolP)
(54,74 mm³ per lato 4, gioco 0,15, altezza 4 + 0,3).

**Perno dalla bozza del taglio a stampo** (1.11.0, `src/app/tools/moldPins.ts`): maschio sul pezzo, sede nella
parte principale, asse = −normale della faccia di taglio (che va dalla sede al pezzo), radice di 1 mm (il pezzo
è sottile), posizioni da `autoLayout` (1 perno a D/L, 1–3 cilindrici); applicato con `applyConnectors` dopo il
taglio. Test in `test:moldcut`: occhio con profondità 2 e gioco 0,15, perni tondo/D/L validi.

### 1.11.6 – superficie di taglio negli angoli concavi (attaccatura braccio/spalla)

**Necessità.** Un anello attorno al braccio vicino alla spalla veniva rifiutato dalla verifica finale
("nessuna auto-intersezione introdotta dal taglio") anche con un percorso pulito: 1 sola coppia di triangoli.
Causa: nella scelta della superficie di taglio il contenimento campiona solo i triangoli **interni** del cap
(quelli con vertici sul contorno vengono saltati, §5). In un angolo concavo del contorno il cap poteva
contenere un'"orecchia": un triangolo con una corda tra due vertici del contorno non consecutivi, che
passava ~0,15 mm sotto la superficie vicino al vertice saltato. Il candidato superava il contenimento,
veniva scelto e la verifica finale lo rifiutava.

**Modifica (`cutEngine.ts`).**
- `createCrossingTester(dm, tol)`: BVH della mesh incisa (una volta per taglio) e test triangolo–triangolo
  di **tutti** i triangoli del cap contro la superficie, con lo stesso criterio della verifica finale
  (Float32, coppie con un vertice in comune escluse, contatti sul contorno entro `min(0,05, 0,25·spigolo)`
  ignorati).
- Un candidato è valido solo se contenimento **e** assenza di attraversamenti sono soddisfatti.
- Se un candidato contenuto attraversa la superficie con triangoli che hanno corde tra vertici del
  contorno, il cap viene rigenerato con quelle corde in `forbiddenChord` (vengono suddivise con un vertice
  interno, come le corde già collegate sulla superficie), fino a 3 volte, purché gli attraversamenti
  diminuiscano e il contenimento resti valido.
- Se nessun candidato è privo di attraversamenti si usa il primo con contenimento valido: **la stessa
  scelta della versione precedente** (il risultato non può peggiorare). Se il primo candidato è valido
  il risultato è identico a prima.

**Effetto.** Anelli disegnati da due viste sul braccio alzato del modello di prova, vicino alla spalla
(5 posizioni × 8/12/20 punti): riusciti da 9/15 a 13/15; anello orizzontale a quota 85 con 12 punti ora
riuscito. I 2 casi restanti cadono nella piega dell'ascella (percorso sulla superficie più lungo del 40%
della corda): con 8 o 20 punti nelle stesse posizioni riescono. Costo: +0,5 s su 590 k triangoli (test
"alta densità"). Test: `test:surfacecut` "anelli attorno al braccio vicino alla spalla".

### Altri moduli del motore (Fasi 3–8)
| Modulo | Funzione |
|---|---|
| `meshStats.ts` | volume, area, gusci, genere, statistiche per guscio |
| `repair/meshDiagnostics.ts` | diagnosi: bordi aperti, fori, non-manifold, orientamento, cavità, degeneri, auto-intersezioni |
| `repair/meshRepair.ts` | riparazioni: saldatura, duplicati, degeneri, orientamento con cavità, separazione non-manifold, chiusura fori, gusci, unione (Manifold), rimesh voxel |
| `moldCut.ts` | taglio a stampo (1.9.0): loft del contorno lungo la vista, booleane Manifold, linea aperta |
| `planeCut.ts` | taglio planare con chiusura per pezzo (Manifold `splitByPlane`) e verifica delle sezioni |
| `connectors.ts`, `connectorPlacement.ts` | incastri e connettori (booleane Manifold, verifiche di interferenza, posizionamento automatico) |
| `io/exporters.ts` | scrittura STL binario, OBJ+MTL, 3MF (materiali, gruppi multiparte), ZIP |
