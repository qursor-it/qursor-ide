# 13 — Roadmap di migrazione verso l'MVP remoto

Scopo: l'ordine dei lavori dalla situazione di oggi allo scenario MVP del brief
(§13), con dipendenze, test di accettazione, stime, rischi e rollback. Strategia
B ([07](07-build-vs-integrate.md)). Avviata il 2026-12-04 con l'approvazione
del proprietario; lo stato è in fondo, § "Stato".

## Fasi

```mermaid
flowchart TD
  P0["P0 Core autonomo su Linux<br/>5-8 gp"] --> P1["P1 Backend Herdr (B1)<br/>14-23 gp"]
  P0 --> P2["P2 Trasporto SSH + app multi-host<br/>8-12 gp"]
  P1 --> P3["P3 Progetti e sessioni remoti<br/>8-14 gp"]
  P2 --> P3
  P3 --> P4["P4 Installazione e aggiornamento<br/>3-5 gp"]
  P4 --> P5["P5 QA su VPS reale + ADR<br/>3-5 gp"]
  P5 --> MVP(("MVP"))
  MVP --> N1["Dopo: B2, routine nel core,<br/>indice transcript remoto,<br/>file/git via core, relay/mobile"]
```

| Fase | Contenuto | Dipende da | gp |
|---|---|---|---|
| **P0** Core autonomo su Linux | (a) build Linux nel gate (`d178432` è il primo passo); (b) modalità servizio: niente `--parent-pid`, niente uscita a vuoto, niente sospensione per finestre; (c) il core crea e migra il DB se è solo (oggi codice 4); (d) porta fissa o socket in config; (e) vault con chiave in file 0600 quando non c'è portachiavi; (f) `hello` controlla `protocolVersion`, `features` riempito | — | 5-8 |
| **P1** Backend Herdr (B1) | (a) client Rust del protocollo a frame (~300 righe, modello: `herdr-app/src/hc.rs`); (b) `HerdrPty` che implementa `MasterPty`/`Child`/`ChildKiller`; (c) label `qursor.session`, `qursor.terminal` su ogni terminale; (d) all'avvio il core riadotta i terminali per label e ricostruisce lo schermo dal primo paint; (e) porte e token MCP/hook stabili tra riavvii del core; (f) avvio di Herdr fissato dal core; (g) lo spike portato in un test d'integrazione Rust (`tests/herdr_integration.rs`), saltato se il binario manca | P0 | 14-23 |
| **P2** Trasporto e multi-host | (a) host in Impostazioni (utente@host, config SSH dell'utente); (b) tunnel con il pool `russh` del core locale verso `127.0.0.1:<porta>` remota; (c) `coreClient(hostId)` con più host (oggi solo `local`); (d) host sulla tab; (e) stato "host irraggiungibile" e riconnessione con backoff; (f) identità dell'host salvata, avviso se cambia | P0 | 8-12 |
| **P3** Progetti e sessioni remoti | (a) progetto = `(hostId, percorso)`; (b) scelta di una cartella sull'host (`fs.list` nel core); (c) `session.start` sull'host con profilo; (d) elenco delle sessioni vive dell'host; (e) i pannelli che leggono il disco locale (file, git, ricerca, intelligence) mostrano "non disponibile su un host remoto" invece di dati sbagliati | P1, P2 | 8-14 |
| **P4** Installazione | Script d'installazione con SHA-256; `qursor-core install/status/logs`; unità `systemd --user`; linger; cartelle per versione; aggiornamento e rollback ([12](12-deployment-strategy.md)) | P3 | 3-5 |
| **P5** QA e decisioni | Scenario MVP completo su un VPS di sviluppo autorizzato con Claude Code e Codex autenticati dall'utente; misure contro `specs/10-performance.md`; ADR finali; spec aggiornate | P4 | 3-5 |
| **Totale** | | | **41-67** |

Le stime non contano: revisione delle PR, attese, e il lavoro "file e git via
core" completo (handoff passo 6, circa 85 comandi), che è dopo l'MVP: 25-40 gp.

## Test di accettazione dell'MVP

Ognuno è uno scenario del brief §13; si esegue sul VPS di sviluppo, dall'app su
Windows.

1. L'installazione su un VPS pulito termina con `qursor-core status` verde.
2. Login di `claude` e `codex` fatto dall'utente nel terminale dell'host;
   Qursor non legge i file di credenziali (controllo: nessun accesso a
   `~/.claude/.credentials.json` nei log di audit e con `strace` durante una
   sessione).
3. L'host si registra dall'app; un host con chiave cambiata produce un avviso.
4. Un progetto sull'host si apre; una sessione Claude parte e risponde.
5. L'app si chiude con "Lasciale girare"; dopo 10 minuti l'agente ha
   continuato (transcript cresciuto).
6. L'app si riapre e si riaggancia alla stessa sessione in meno di 2 s con RTT
   reale; schermo corretto anche con la TUI a schermo intero.
7. Interrompere (Ctrl-C) e continuare funziona.
8. `qursor-core` si aggiorna sul server con la sessione viva: la sessione
   resta.
9. Riavvio del VPS: la sessione appare "interrotta" con l'azione "riprendi"
   (`--resume`), mai rilanciata da sola.

## Registro dei rischi

| # | Rischio | Prob. | Impatto | Mitigazione | Responsabile del controllo |
|---|---|---|---|---|---|
| R1 | Herdr cambia API o si ferma (un solo maintainer) | Media | Alto | Versione fissata, test di conformità P1(g), uscita B→C (15-25 gp) | P1 |
| R2 | Il path Linux di `qursor-core` ha difetti mai visti (mai eseguito, #7/#20; non compilava; 9 test falliscono, #25) | Alta (confermata) | Medio | P0 mette la build Linux e i test del core nel gate locale | P0 |
| R3 | Doppia verità sullo stato dei terminali tra core e Herdr | Media | Medio | Matrice di [08](08-target-architecture.md); solo labels nel core | P1 |
| R4 | Gli agenti usano il socket Herdr e aggirano le policy | Bassa (utente singolo) | Alto (aziende) | Documentare nell'ADR; sandbox per agente prima di uso aziendale | dopo MVP |
| R5 | 85 comandi su disco locale rendono il remoto "a metà" | Alta | Medio | P3(e): stato esplicito "non disponibile"; piano separato per file/git via core | P3 |
| R6 | Termini dei provider cambiano (2026 ha già visto restrizioni) | Media | Alto | Solo binari ufficiali non modificati, login nel terminale, nessuna credenziale toccata | P5 |
| R7 | Migrazioni DB non additive rompono il rollback | Media | Medio | Regola di #23 (solo additive) applicata da P0 | P0 |
| R8 | Memoria sul server: ~7 MB per sessione con scrollback pieno, più il `vt100` del core in B1 | Media | Basso | B2 elimina il `vt100`; `history_mb` configurabile | dopo MVP |
| R9 | Latenza percepita su reti lente (eco = RTT + ~2 ms) | Media | Medio | Misura in P5; eco locale solo se serve | P5 |
| R10 | Telemetria introdotta da dipendenze | Bassa | Alto (regola del progetto) | Solo herdr-core (nessuna telemetria verificata con grep); controllare a ogni aggiornamento del pin | P1 |

## Rollback

- **P0, P2, P3, P4** sono additivi: il core locale su Windows continua come oggi.
- **P1** è dietro una scelta di configurazione (`backend = "native" | "herdr"`),
  attiva di default solo sui server. Tornare indietro = cambiare la config e
  riavviare; i terminali Herdr vivi restano finché non finiscono.
- Lo spike (`spikes/herdr-backend/`) si cancella senza effetti.

## Test plan (oltre ai test di accettazione)

| Livello | Cosa | Dove |
|---|---|---|
| Unità | Codifica/decodifica dei frame Herdr, mappa label → sessione, traduzione errori | `crates/qursor-core/src/services/herdr/*` (in-module) |
| Integrazione | I controlli T01-T18 dello spike, in Rust, contro il binario fissato | `crates/qursor-core/tests/herdr_integration.rs` |
| Protocollo v1 | `hello` con versione sbagliata rifiutato; `events.since`; idempotenza di `session.start` | test esistenti del server del core |
| App | Multi-host nel mock bridge; stato "host irraggiungibile" | `tests/smoke/` (`@smoke`) |
| Manuale | Scenario MVP sul VPS, finestra reale (skill `manual-qa`) | P5 |

## Stato (2026-12-05)

Tutto sul branch `ccr-7e25a7f9-hmomgg` (PR #23, bozza, non unita).

| Fase | Fatto | Prova | Manca |
|---|---|---|---|
| P0 | (a) build Linux; #25 corretto, 708/708 test del core su Linux (uno solo da utente normale); (b) `--service`; (c) il core migra da solo; (d) `--port`; (e) chiave del vault in `secrets.key` 0600; (f) `hello` controlla `protocolVersion`, `features` = `["service"]` | `core_ws.rs`, test del vault, M1 | — |
| P1 | (a) client del protocollo a frame (`services/herdr.rs`); (b) `MasterPty`/`Child` su herdr; (c) label `qursor.project`, `.kind`, `.agent`, `.session`, `.key`, `.tools`; (d) riadozione all'avvio con 2000 righe di storia; (e) server MCP sulla stessa porta e token; (g) `tests/herdr_integration.rs`; `core.shutdown {keepTerminals}` su herdr | test d'integrazione, M2 | (e) bridge IDE di Claude dopo la riadozione; (f) è l'opzione `--herdr <bin>`, il pin è in P4 |
| P2 | (a) un server diventa host con `coreHost` nel form (F51, ADR-0132); (b) `host.connect`: tunnel col pool `russh` del core locale, versione controllata; (c) `coreClient(serverId)`; (d) tab sul core del server, con icona e stato; (e) banner "host irraggiungibile", errori definitivi senza nuovi tentativi, Riconnetti; (f) chiave dell'host già verificata dal pool | test con sshd reale, test unitari del client, 4 test smoke | la QA nella finestra reale contro un core su un server; un elenco delle shell di un host (P3) |
| P3 | prima fetta (ADR-0136): progetto nel database del core dell'host (`project.add`), sessione d'agente avviata da "New agent session…" in una scheda core, ritrovata per `clientKey` o id di sessione; "Sessions on this server…"; chiudere la scheda la lascia viva; End session con conferma; Resume solo dalla persona. Seconda fetta (ADR-0137): progetti dell'host nella barra Workspace mentre l'host è connesso (`project.list`), pagina del progetto, pannello laterale "Not available on a remote host." | test core_ws, 3 test smoke, QA nella finestra reale contro il VPS simulato con un `claude` finto (avvio, chiusura e riapertura, riavvio del core dell'host, End session, Resume) | scelta della cartella sfogliando; profili sull'host; agenti veri con login (P5) |
| P4 | `scripts/server/install.sh`: pin di herdr con SHA-256, licenza, cartelle per versione, unità systemd con `KillMode=process`, `--status`, `--rollback`; rilascio Linux musl statico su ogni tag con `SHA256SUMS` e `install.sh --version` (ADR-0135) | M2 sul VPS simulato; `--version` provato con un `curl` finto sul PATH e una build musl x86_64 locale | il primo rilascio vero del workflow; prova con systemd vero e linger |
| P5 | test 8 (aggiornamento con sessione viva) su VPS simulato, con una shell | M2 | VPS reale, agenti autenticati dall'utente, misure con RTT reale, test 1-7 e 9 |

Perché P3 e il resto di P2 non sono fatti qui: cambiano il modello dei progetti
e l'interfaccia, e la regola del progetto chiede di provarli nella finestra
reale con screenshot. P5 richiede un VPS reale e i login di Claude e Codex fatti
dall'utente: non sono disponibili in questo ambiente.
