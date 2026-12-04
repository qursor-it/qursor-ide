# 10 — Ciclo di vita delle sessioni

Scopo: dire cosa succede a una sessione in ogni scenario del brief (§9), con la
strategia B. "Misurato" vuol dire provato nello spike ([15](15-poc-results.md));
"progetto" vuol dire comportamento da costruire.

Cinque livelli di persistenza, separati:

1. **Processo**: il programma dell'agente è ancora vivo.
2. **Stato applicativo**: sessione, routine, deleghe, approvazioni nel DB.
3. **Transcript**: i file del provider sull'host.
4. **Sessione del provider**: si può riprendere (`claude --resume`, `codex resume`).
5. **Terminale**: schermo e scrollback da mostrare al riaggancio.

| Scenario | Processo | Stato app | Transcript | Ripresa provider | Terminale | Base |
|---|---|---|---|---|---|---|
| Client desktop chiuso | Vive | Vive | Cresce | Non serve | Snapshot al rientro | Misurato (T07-T10) |
| Il client perde la connessione | Vive | Vive | Cresce | Non serve | Snapshot al rientro | Misurato (T07-T09) |
| Il dispositivo cambia rete | Come sopra: la connessione SSH cade e si rifà | | | | | Misurato come T07-T09 |
| Un secondo client si collega | Vive | Condiviso | — | — | Entrambi vedono lo stesso flusso | Misurato (T11) |
| Due client scrivono insieme | Vive | — | — | — | Byte intercalati, nessuna perdita, ordine per client mantenuto | Misurato (T11b) |
| L'agente chiede un'approvazione | Aspetta | Richiesta in coda nel core, persistita | — | — | — | Progetto (oggi in coda in memoria, design fase 1 §5b) |
| Il processo termina in modo inatteso | Morto | Evento `terminalExit` | Fino all'ultimo byte | `--resume` su richiesta | Ultimo schermo leggibile | Misurato in parte (T12, T16) |
| Aggiornamento del daemon | Vive | Vive | — | Non serve | Schermo esatto | Misurato per Herdr (T15: 0,42 s) |
| Crash di `qursor-core` | Vive (Herdr lo tiene) | DB intatto; approvazioni in attesa scadono | — | — | Ricostruito dal paint Herdr | Progetto (B1); il lato Herdr è misurato |
| Crash di Herdr core | Vive (holder) | — | — | — | Schermo "inexact" | Misurato (T14: core riavviato dall'holder in 3,2 s) |
| Crash dell'holder Herdr | **Morto** (nessun orfano) | Evento `lost` → stato "fermata" | Fino all'ultimo byte | `--resume` proposto | Ultimo snapshot su disco | Misurato (T16) |
| Riavvio del VPS | **Morto** | DB intatto | Intatto | `--resume` per Claude; `codex resume` | Terminali `keep` → shell nuova; agenti → ripresa | Misurato in parte (T17) |
| Rate limit del provider | Vive, l'agente aspetta o esce | Lo scheduler non lancia nuove routine per quel provider | — | — | — | Progetto |
| La subscription chiede un nuovo login | L'agente mostra il login nella TUI | Stato "needs_login" dal testo dello schermo o dall'uscita | — | — | L'utente fa il login nel terminale | Progetto; Qursor non tocca le credenziali |
| Routine schedulata senza client | Parte | Registrata nel DB | — | — | Visibile al rientro | Progetto: lo scheduler va spostato nel core (oggi nell'app, [01](01-current-architecture.md) §2.11) |

## Regole che ne derivano

- **Nessuna promessa sul riavvio del sistema operativo.** Dopo un reboot i
  processi sono morti (T17). Il core, al primo avvio, segna le sessioni che
  erano vive come "interrotte" e offre la ripresa con il comando del provider.
  Non riesegue mai un comando da solo (come Herdr `keep`).
- **Le approvazioni non sopravvivono a un riavvio del core.** Una richiesta in
  attesa diventa "scaduta"; l'agente la rifà (regola T3). Nessuna risposta
  automatica.
- **Il core sul server non si sospende per assenza di finestre.** La regola di
  fase 1 "nessuna finestra = invisibile" sospenderebbe tutto (handoff, "Decisioni
  aperte"). Sul server: timer di sospensione disattivato di default.
- **Herdr parte prima del core e senza client.** `qursor-core` lo avvia con
  `herdr-core server start` all'avvio del servizio, così le routine trovano un
  runtime anche a client spenti.
- **Ripresa del provider.** Claude Code accetta già `--resume` (usato da
  ADR-0128/0130). Codex e OpenCode hanno comandi di ripresa propri; Qursor salva
  l'id di sessione (`sessionAdopted`). Herdr OSC 7577 non serve: le CLI non lo
  emettono, e la ripresa la guida il core.
