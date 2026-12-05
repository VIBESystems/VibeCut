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
