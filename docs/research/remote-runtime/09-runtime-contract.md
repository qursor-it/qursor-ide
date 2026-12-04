# 09 — Contratto del runtime

Scopo: decidere se serve un nuovo protocollo, e fissare le regole dei due
contratti che esistono già.

## Decisione: nessun nuovo protocollo

Ci sono già due contratti. Ne basta aggiungere pochi elementi.

| Contratto | Tra | Stato | Cosa cambia |
|---|---|---|---|
| **v1 Qursor** | App ↔ `qursor-core` (locale o remoto) | Implementato: WebSocket, `hello` con segreto, 48 metodi, 13 eventi, frame binari con snapshot ([01](01-current-architecture.md) §5) | Aggiunte solo additive, sotto |
| **Herdr generation 1** | `qursor-core` ↔ herdr-core sullo stesso host | Esterno, OpenRPC, "cresce soltanto" ([02](02-herdr-analysis.md) §2) | Usiamo un sottoinsieme fisso |

Adottare il protocollo Herdr anche verso l'app (eliminando v1) **non va bene**:
l'app ha bisogno di sessioni, deleghe, policy, attenzione e vault, che Herdr non
conosce. Inventare un terzo protocollo "Qursor Runtime" **non serve**: v1 è già
pensato per più host (regole 7.1-7.4 del design di fase 1).

## Corrispondenza con le operazioni del brief

| Operazione del brief | v1 oggi | Aggiunta |
|---|---|---|
| `runtime.connect()` | `hello` → `server_info` | Il core **deve** controllare `protocolVersion` e `capabilities` (oggi li ignora, `client.rs:162`) |
| `runtime.health()` | `ping`/`pong`, `core.counts` | `core.info`: versione, uptime, versione Herdr, stato di Herdr |
| `runtime.capabilities()` | `server_info.features` (sempre vuoto) | Riempirlo: `remote`, `herdr`, `routines`, `fs` |
| `workspace.list/create/inspect()` | Nell'app (disco locale) | `fs.list`, `project.inspect` nel core, per i progetti remoti |
| `session.create()` | `session.start`, `terminal.spawn` | — |
| `session.list/inspect()` | `terminal.list`, `terminal.suspended` | — |
| `session.attach/detach()` | `terminal.attach {snapshot}`, `terminal.detach` | — |
| `session.sendInput/resize()` | Frame binari `Input`, `Resize` | — |
| `session.interrupt()` | Input `0x03` | Opzionale: mappare su `terminal.interrupt` di Herdr |
| `session.terminate()` | `terminal.kill` | — |
| `events.subscribe()` | Eventi push dopo `hello` | Numero di sequenza su ogni evento |
| `events.resume()` | Non esiste | `events.since {seq}` → eventi mancanti oppure `snapshot_required` (modello T3, [03](03-t3-code-analysis.md)) |

## Regole

- **Identificatori stabili.** `hostId` (già in `core/host-id`), id di sessione
  dell'agente (già), id di terminale del core. L'indirizzo Herdr (`t7`) resta
  interno al core e non arriva mai all'app.
- **Ownership.** Vince l'ultimo client che interagisce per il resize (già così
  in v1 e in Herdr, T11c). L'input di più client non ha lock: arriva byte per
  byte (T11b). Va bene per un utente solo; un lock d'input è una scelta UI, non
  di protocollo.
- **Idempotenza.** `session.start` e `terminal.spawn` accettano un
  `clientRequestId`; il core risponde allo stesso id con lo stesso risultato
  per 10 minuti. Serve per la riconnessione a metà di una richiesta. Le
  mutazioni non si ripetono da sole dopo una riconnessione (regola T3).
- **Errori.** `rpc_error {kind, message}` con `kind` stabili (come Herdr:
  `not_found`, `invalid_params`, `spawn_failed`, `unavailable`). Gli errori di
  Herdr si traducono 1:1 quando hanno senso per l'app.
- **Versioni.** `protocolVersion` resta 1 finché le aggiunte sono additive.
  Nuovi valori enum solo ai client che dichiarano la capability (regola Paseo).
  Verso Herdr: richiedere `generation == 1` e i metodi usati in `hello.methods`.
- **Backpressure.** Verso l'app: oggi 8 MiB per client, poi chiusura. Sul
  server la soglia va ritarata per reti lente: oltre 4 MiB si smette l'output
  dal vivo e si manda uno snapshot (design §4, non ancora fatto). Verso Herdr:
  crediti per canale, finestra 256 KiB, repaint oltre 4 MiB (M03).
- **Ordine degli eventi.** Totale per connessione, con `seq` crescente per host.
  Dopo un riavvio del core `seq` riparte: `server_info` porta un `epoch` nuovo e
  il client rifà lo snapshot.
- **Riconnessione e recovery.** Il client: `hello` → `events.since` (o
  snapshot) → `terminal.attach {snapshot:true}` per le tab visibili. Misurato con
  Herdr: 219 ms su loopback, 491 ms con 30 ms di RTT (T09).
- **Concorrenza.** Più client sullo stesso terminale sono supportati da v1 e da
  Herdr (T11). Una seconda finestra dell'app resta fuori dall'MVP.

## Sottoinsieme Herdr usato da `qursor-core`

`hello`, `terminal.run` (con `labels`, `size`, `cwd`, `env`), `terminal.list`
(filtro per label), `terminal.get`, `terminal.attach`, `terminal.kill`,
`terminal.read`, `events.subscribe`, `server.status`. Dieci metodi; tutti
esercitati dallo spike.
