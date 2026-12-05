# VibeCut – Rapporto Fase 7 · Gestione dei componenti e dei colori

## Realizzato
- **Elenco** dei componenti con gruppi (comprimibili), selezione singola e multipla, visibilità individuale e di gruppo.
- **Rinomina**: doppio clic sulla riga o campo "Nome" nelle proprietà. **Gruppi**: crea dalla selezione,
  rinomina (doppio clic), selezione dei membri (clic sull'intestazione), mostra/nascondi, togli dal
  gruppo, separa.
- **Colori**: campione cliccabile nella riga (applica a tutta la selezione se la riga è selezionata) e
  selettore nelle proprietà; "usa colore del materiale" per tornare al colore importato.
- **Duplicazione**: la copia condivide la geometria (versione immutabile: nessun dato duplicato in
  memoria, verificato: stesso numero di geometrie e MB) ed è affiancata in X.
- **Spostamento e rotazione**: gizmo e valori (Fase 2) + **spostamento della selezione multipla** di un vettore.
- **Ripristino della posizione originale** (trasformazione al momento dell'import o della creazione).
- **Eliminazione** (annullabile). Tutte le operazioni sono passi della cronologia.
- **Materiali dai 3MF** (`engine/io/threeMF.ts`): `basematerials` (nome + colore) e `colorgroup`
  (colori) a livello di oggetto o di triangolo (si usa il materiale prevalente, con avviso se sono più
  d'uno); progetti **Bambu Studio**: nome dell'oggetto e colore del filamento dell'estrusore assegnato
  (`Metadata/model_settings.config` + `filament_colour` di `Metadata/project_settings.config`).
  Il colore del componente parte dal colore del materiale; il materiale importato resta visibile nelle proprietà.

## Test (`npm run test:components`, 3/3)
- 3MF con materiali di base per oggetto scritto da **lib3mf**: nomi e colori corretti per ogni oggetto.
- 3MF con colori per triangolo (lib3mf): colore prevalente + avviso.
- **Progetto reale generato dalla CLI di Bambu Studio 02.09.02.62** (`--export-3mf` di due STL):
  2 oggetti con il nome Bambu, colore del filamento #00AE42, volume dell'umanoide identico all'STL di
  partenza (le trasformazioni di disposizione sul piatto vengono applicate).
Regressione import 12/12.

Browser: import di progetto Bambu + 3MF con materiali (colori corretti), rinomina, colore, duplicazione
(memoria invariata), gruppo (creazione, rinomina, selezione, spostamento di 15 mm, nascondi/mostra,
separazione + annulla), ripristino posizione.

## Limitazioni
- Un componente ha un solo colore: i 3MF con colori diversi per triangolo (es. pittura multicolore di
  Bambu Studio, attributi `paint_color`) vengono importati con il colore prevalente o dell'estrusore.
- I materiali OBJ (file `.mtl` separato) non vengono letti.
- I gruppi non si annidano e non hanno una trasformazione propria (si spostano i membri).
