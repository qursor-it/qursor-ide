# 15 — Risultati dello spike

Scopo: i risultati misurati, senza interpretazione aggiuntiva. Dati grezzi:
`spikes/herdr-backend/results/loopback.json` e `results/rtt30ms.json`
(2026-12-04, herdr-core 0.1.23). Piano e ambiente: [14](14-poc-plan.md).

## Esito: 20 controlli eseguiti (T01-T18 più T11b e T11c): 16 PASS, 0 FAIL, 4 INFO

| Id | Esito | Osservato |
|---|---|---|
| T01 | PASS | Core avviato dalla prima connessione. SSH da solo 209 ms; connessione + avvio a freddo 227 ms; a caldo 193 ms |
| T02 | PASS | generation 1, versione 0.1.23, features `framed, attach, events, status, resize_notifications, automatic_input, ...` |
| T03 | PASS | Terminale `live`, PID registrato |
| T04 | PASS | `hello` → `ack:hello` |
| T05 | PASS | Righe `tick N` in streaming sul canale |
| T06 | PASS | RESIZE 120x40 → il programma vede `size:120x40` |
| T07 | INFO | Pipe SSH chiusa senza detach né kill |
| T08 | PASS | PID vivo; contatore da 2 a 9 in 3 s senza client |
| T09 | PASS | Connessione + attach + primo paint con l'output precedente: **219 ms** (loopback), **491 ms** (RTT 30 ms) |
| T10 | PASS | `terminal.list` mostra la sessione `live` con il suo nome; snapshot eventi con `seq` |
| T11 | PASS | Input di A visto da B, e di B visto da A |
| T11b | PASS | 60/60 righe, ordine per client mantenuto. Nessun lock d'input: righe scritte a metà da due client si mescolano |
| T11c | INFO | A 90x20, poi B 130x45 → il programma vede 130x45 (decide l'ultimo che agisce) |
| T12 | PASS | `terminal.kill` → CLOSE `{reason: killed, signal: 1}` a entrambi i viewer; agente **e nipote** morti (cfr. #12 di Qursor) |
| T13 | PASS | `not_found`, `unknown_method` (-32601), `invalid_params` (-32602), `spawn_failed`; la connessione resta usabile |
| T14 | PASS | `kill -9` del core: l'holder lo riavvia in **3,2 s**; agente vivo, schermo `inexact` |
| T15 | PASS | `server restart`: di nuovo pronto in **0,42 s**; agente vivo, schermo `exact` |
| T16 | INFO | `kill -9` dell'holder: terminale `finished`, motivo `holder_lost`; agente e nipote morti, **nessun orfano** |
| T17 | INFO | Dopo il "reboot" un terminale `keep` torna come **shell nuova** (nuovo PID), non come il programma di prima. Vecchio output non visibile (`restore_screen` è spento di default) |
| T18 | PASS | Claude Code (TUI a schermo intero): dopo detach e riaggancio, tutte le parole dello schermo tornano nel paint; `terminal.read` uguale prima e dopo |

## Metriche

| Metrica | Herdr (via SSH) | `qursor-core` di oggi (stessa macchina) | Note |
|---|---|---|---|
| Runtime a riposo | 4,9 MB RSS, 0,1 % CPU (solo core; l'holder nasce col primo terminale) | non misurato (il core non parte senza DB dell'app) | |
| Tasto → eco, loopback | p50 **1,09 ms**, p95 1,47 ms, max 3,1 ms | p50 8,2 ms, p95 15,8 ms (in-process) | Qursor raggruppa l'output in finestre di 16 ms per scelta (design fase 1 §4). Non è un limite del PTY |
| Tasto → eco, RTT 30 ms | p50 **32,4 ms**, p95 33,4 ms | — | Herdr + SSH aggiungono circa 2 ms sopra la rete |
| Throughput 50 MB, nessun viewer | **544 ms** (50,5 MB) | — | Velocità con cui holder e core consumano il PTY |
| Throughput 50 MB, viewer via SSH | 1.134 ms fino all'ultima riga; il viewer riceve 13,3 MB | 1.291 ms (52,4 MB, tutti consegnati, in-process) | Herdr manda un repaint invece dell'arretrato oltre 4 MiB: il viewer arriva alla fine senza ricevere tutto |
| 100 sessioni | 100/100 vive; spawn 0,60 s; kill 0,43 s; **42 KiB** di runtime per sessione | — | Più il programma stesso |
| Scrollback pieno | **~7 MB** di runtime per sessione (20 x 4 MB di output) | `vt100` 5.000 righe, non misurato | `history_mb` di Herdr: 5 MB di default |
| Riconnessione | 219 ms loopback / 491 ms RTT 30 ms | — | |
| Ripresa da crash del core | 3,2 s | Le sessioni muoiono con il core | |
| Riavvio pianificato | 0,42 s, sessioni vive | Le sessioni muoiono (Claude ripreso con `--resume`) | |

Riferimento Windows di `specs/10-performance.md` §P9: throughput 25,7 s, eco
p95 15,9 ms. Il numero Linux di `qursor-core` qui sopra è la prima misura Linux
del core.

## Altre verifiche

| Verifica | Risultato |
|---|---|
| `qursor-core` compila su Linux? | **No** a `12a7afc`: `dunce` dichiarata solo per Windows, usata in `server_files.rs:283`. Corretto in `d178432` (una riga nel manifest). Build release 1 m 37 s, binario 14 MB, dinamico su glibc + libz |
| Test di `qursor-core` su Linux | 699/708 passano, **9 falliscono** (issue #25). Il più grave: l'output di un processo breve (`echo`) si perde. Il path Linux del backend nativo non è pronto per un server |
| `qursor-core` parte senza app? | **No**: `factorai.db does not exist: the app creates and migrates it`, codice 4 |
| Herdr dà agli agenti il socket di controllo? | **Sì**: `HC_TERMINAL_SOCKET`, `HC_TERMINAL_ID`, `HC_SCOPE` in ogni terminale. Passare `env` con valori vuoti non li toglie; dall'interno l'agente esegue `herdr-core ls` |
| Build di Herdr da sorgente | Non riuscita qui: Zig 0.16 scarica pacchetti da host bloccati dal proxy (codeberg.org, deps.files.ghostty.org). `cargo check` dei crate Rust passa |

## M1: `qursor-core` come servizio, via tunnel SSH (2026-12-05)

Dopo P0 (`--service`, migrazione nel core, chiave del vault in file, controllo
di `protocolVersion`). Stesso "VPS" dello spike (utente `hcvps`, sshd su
loopback). Il core gira come servizio con il backend PTY nativo, non ancora con
Herdr. Script: `spikes/herdr-backend/m1_core_over_ssh.py`.

| Controllo | Esito |
|---|---|
| Il core parte su una cartella vuota, crea e migra il DB, ascolta solo su `127.0.0.1:47200` | PASS |
| `core.json` (con il segreto) ha permessi 600; il segreto passa solo dentro SSH | PASS |
| `hello` attraverso `ssh -L`: `server_info` in 56 ms, `features` = `["service"]` | PASS |
| Una shell parte; il client esce; la shell continua; un nuovo client si riaggancia in 44 ms e lo snapshot contiene l'output prodotto mentre nessuno era connesso | PASS |
| Un `hello` con `protocolVersion` 2 viene chiuso con la ragione "this core speaks protocol 1, not 2" | PASS |

Non provato in M1: aggiornamento del core con le sessioni vive (richiede P1,
Herdr) e RTT reale.

## M2: aggiornamento del core con una sessione viva (2026-12-05)

Dopo P1 (backend herdr, riadozione) e P4 (`scripts/server/install.sh`). Stesso
"VPS"; core installato dallo script, avviato con `--herdr`. Script:
`spikes/herdr-backend/m2_update_keeps_sessions.py`. È il test di accettazione 8
dell'MVP ([13](13-migration-roadmap.md)), con una shell al posto di un agente.

| Controllo | Esito |
|---|---|
| Installazione: herdr 0.1.23 verificato con SHA-256, licenza e notice copiati, cartella per versione, link `current` | PASS |
| Uno SHA-256 sbagliato del core: niente installato, codice 1 | PASS |
| M1 ripetuto con il backend herdr (hello 26 ms, riaggancio 46 ms) | PASS |
| Una shell con un ciclo che stampa un tick ogni 0,5 s; `core.shutdown {keepTerminals}`; nuova versione installata; nuovo core avviato | la versione cambia: PASS |
| Il nuovo core ritrova la shell (`terminal.list`) | PASS |
| Lo schermo riadottato contiene i tick vecchi e quelli nuovi continuano; il ciclo non è ripartito | PASS |
| Dall'inizio dell'aggiornamento al riaggancio del client | 2,8 s |
| `install.sh --rollback` rimette la versione precedente | PASS |

Non provato: systemd (il container non ne ha; lo script stampa il comando di
avvio), `loginctl enable-linger`, un agente vero al posto della shell.

## Cosa non è stato provato

- **Agenti autenticati.** Nessuna credenziale di Claude, Codex o OpenCode nella
  sandbox. Claude è stato provato solo fino alla schermata iniziale. Codex e
  OpenCode non sono installati.
- **Un VPS reale** con systemd utente, linger, logout e riavvio vero.
- **Rete reale**: solo un ritardo fisso, niente perdita di pacchetti né cambio
  di IP.
- **Il backend Herdr dentro `qursor-core`**: lo spike è un client Python
  separato. L'integrazione Rust è il primo passo della roadmap.
- **Herdr su Windows e macOS.**
- **Durata**: nessuna prova di ore o giorni.
