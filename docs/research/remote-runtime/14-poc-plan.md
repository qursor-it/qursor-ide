# 14 — Piano dello spike

Scopo: verificare con prove se herdr-core può essere il backend di esecuzione di
Qursor su un server remoto. Codice: `spikes/herdr-backend/` (isolato, nessun
import dal resto del repository; per toglierlo basta cancellare la cartella).

## Ambiente

- Sandbox Linux usa-e-getta (x86_64, 4 CPU, 15 GB RAM), non un server reale.
- "VPS" = utente Linux dedicato `hcvps` senza privilegi, raggiunto con `sshd` su
  `127.0.0.1:2222`, solo chiave. Nessun server, credenziale o configurazione SSH
  esistente è stato toccato.
- herdr-core 0.1.23, binario ufficiale da `releases.herdr.dev`, SHA-256
  controllato contro `core/latest.json`. Lo script d'installazione non è stato
  eseguito.
- Nessun systemd utente nella sandbox: è stata creata `/run/user/<uid>` (0700),
  come farebbe `systemd-logind`. Herdr ha usato lo spawn staccato semplice.
- Latenza di rete: il kernel non ha `netem`; `delay_proxy.py` aggiunge 15 ms per
  direzione (RTT 30 ms) davanti a sshd.
- Agente: `mock_agent.py` (deterministico: tick, eco dell'input, dimensione,
  un nipote `sleep`) e Claude Code 2.1.337 **non autenticato** (prova della TUI
  reale). Codex e OpenCode non erano installati; nessuna credenziale di provider
  è stata usata.

## Controlli

| Id | Controllo del brief | Come si verifica |
|---|---|---|
| T01 | Avvio del runtime headless | Core fermato; la prima `connect` lo avvia |
| T02 | Connessione programmatica | `hello` a frame su `ssh -T vps herdr-core connect`: generation 1, metodi |
| T03 | Avvio di una sessione | `terminal.run` del mock agent |
| T04 | Invio dell'input | Frame DATA sul canale; atteso `ack:hello` |
| T05 | Streaming dell'output | Righe `tick N` sul canale |
| T06 | Resize | Frame RESIZE 120x40; il programma riporta `size:120x40` |
| T07 | Disconnessione del client | Chiusura brusca della pipe SSH |
| T08 | Persistenza del processo | PID vivo e contatore che avanza per 3 s senza client |
| T09 | Riconnessione | Nuova connessione + attach; tempo al primo paint |
| T10 | Recupero dello stato | `terminal.list`, snapshot di `events.subscribe`, output precedente nel paint |
| T11 | Due client sulla stessa sessione | Input di A visto da B e viceversa |
| T11b | Due client scrivono insieme | 60 righe intercalate: nessuna perdita, ordine per client |
| T11c | Resize con due client | Chi agisce per ultimo decide |
| T12 | Terminazione controllata | `terminal.kill`: CLOSE ai viewer, agente **e nipote** morti |
| T13 | Gestione errori | Terminale inesistente, metodo ignoto, parametri errati, programma inesistente |
| T14 | Crash del core Herdr | `kill -9` del core |
| T15 | Riavvio pianificato (come un aggiornamento) | `herdr-core server restart` |
| T16 | Crash dell'holder | `kill -9` dell'holder: orfani? |
| T17 | "Reboot" | `kill -9` di tutti i processi dell'utente, poi nuovo avvio |
| T18 | TUI reale a schermo intero | `claude` non autenticato: detach, riaggancio, schermo uguale |

## Metriche

| Id | Metrica |
|---|---|
| M01 | CPU e RSS del runtime a riposo (10 s) |
| M02 | Tasto → eco (200 campioni, pause 20-50 ms), loopback e RTT 30 ms |
| M03 | Throughput di 50 MB, con e senza viewer |
| M04 | 100 sessioni contemporanee: spawn, kill, RSS per sessione |
| M05 | RSS per sessione con scrollback pieno (20 x 4 MB) |
| Base | `qursor-core` `baseline_throughput` / `baseline_echo` sulla stessa macchina |

## Regola

Un controllo è PASS solo se l'asserzione è stata eseguita. INFO vuol dire
"comportamento osservato e registrato", senza un valore atteso.
