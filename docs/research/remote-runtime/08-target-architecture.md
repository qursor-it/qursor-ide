# 08 — Architettura target

Scopo: dire quale forma prende il sistema con la strategia B
([07](07-build-vs-integrate.md)), chi è la fonte di verità per ogni dato, e
cosa resta dell'architettura proposta nel brief (§7).

## Valutazione dell'architettura del brief

L'ipotesi del brief mette sotto `qursor-core` una **Runtime Interface** con tre
implementazioni (Native, Herdr, Future). Giudizio:

- **Una Runtime Interface pubblica è overengineering oggi.** Esiste un solo
  runtime esterno credibile (Herdr). Paseo e Orca hanno terminal worker propri,
  in Node, non riutilizzabili come servizio. Un'astrazione con un solo cliente
  reale si disegna male.
- **Il punto di inserimento esiste già.** `TerminalManager` usa i trait
  `MasterPty`, `Child` e `ChildKiller` di `portable-pty`
  (`crates/qursor-core/src/services/terminal.rs:770-862`). Anche il PTY SSH
  passa da lì. Un backend Herdr implementa questi trait. Nessuna nuova
  interfaccia, nessun nuovo crate.
- **Due backend solo durante la transizione.** Nativo (portable-pty) per
  Windows locale e per i test; Herdr per i server Linux. Se Windows passa a
  Herdr, il backend nativo si cancella.
- I blocchi "Orchestration / Policies / Scheduler" del brief sono già moduli di
  `qursor-core`. Non servono nuovi livelli: serve spostare nel core lo scheduler
  delle routine e le operazioni su disco ([13](13-migration-roadmap.md)).

## Forma raccomandata

```mermaid
flowchart LR
  subgraph PC["Computer dell'utente"]
    IDE["Qursor IDE<br/>(Tauri + React)"]
    LC["qursor-core locale<br/>(backend nativo)"]
    IDE -- "WS loopback<br/>protocollo v1" --> LC
  end
  subgraph VPS["VPS Linux (utente non root)"]
    RC["qursor-core<br/>servizio systemd --user"]
    HC["herdr-core (core)"]
    HO["herdr holder<br/>(possiede i PTY)"]
    AG["CLI ufficiali<br/>claude / codex / opencode"]
    DB[("factorai.db<br/>sessioni, routine,<br/>deleghe, approvazioni")]
    RC -- "socket Unix 0700<br/>JSON-RPC a frame" --> HC
    HC --- HO
    HO -- "PTY" --> AG
    AG -- "hook HTTP + MCP<br/>(loopback)" --> RC
    RC --- DB
  end
  IDE -- "tunnel SSH<br/>(stesso protocollo v1)" --> RC
```

Regole:

1. **L'app parla solo con `qursor-core`**, in locale e in remoto, con lo stesso
   protocollo (regola 7.1 del design di fase 1 già rispettata). L'app non parla
   mai con Herdr.
2. **`qursor-core` è il control plane** sulla macchina degli agenti: hook,
   server MCP, policy, deleghe, approvazioni, routine, DB.
3. **Herdr è il piano di esecuzione**: processi, PTY, schermo, scrollback,
   sopravvivenza ai riavvii del control plane.
4. **Gli agenti girano sulla stessa macchina del loro `qursor-core`.** Gli hook
   HTTP e i server MCP sono in loopback ([01](01-current-architecture.md) §5).
5. **Un utente Linux per daemon**, come Paseo e Herdr. Multi-utente = più utenti
   Linux o più VM ([11](11-security-model.md)).

### Due passi per Herdr dentro il core

- **B1 (MVP).** Herdr implementa i trait PTY. `qursor-core` continua a leggere i
  byte, a passarli al suo `vt100` e al coalescer, e a servirli all'app come
  oggi. Al riavvio `qursor-core` ritrova i terminali per *label*
  (`qursor.session=<id>`), si aggancia, e ricostruisce lo schermo dal primo
  paint di Herdr. Cambio piccolo, renderer invariato.
- **B2 (dopo l'MVP).** Il core smette di emulare il terminale: chiede gli
  snapshot a Herdr (libghostty-vt, TUI a schermo intero incluse, T18) e usa i
  suoi eventi `title`, `size`, `foreground`. Cancella `screen.rs`, buona parte di
  `osc_title.rs`, e chiude #21.

## Matrice delle responsabilità (fonte di verità)

| Dato | Fonte di verità | Chi ne tiene una copia | Note |
|---|---|---|---|
| Project | App (elenco, layout, preferiti) | — | Un progetto remoto è `(hostId, percorso sull'host)`. Il percorso è una stringa dell'host (regola 7.1) |
| Workspace / worktree | `qursor-core` dell'host + git sull'host | App (vista) | `WorktreeStore` è già nel core |
| Session (id agente, profilo, origine) | DB dell'host (`qursor-core`) | App (cache UI) | Oggi il DB è dell'app; sul server lo migra il core |
| Process / PTY | **Herdr** (holder) | `qursor-core`: solo la mappa sessione → indirizzo Herdr, nelle labels | Nessuno stato di processo duplicato |
| Terminal (schermo, scrollback) | **Herdr** (libghostty-vt) | `qursor-core` `vt100` come cache in B1, eliminato in B2 | |
| Agent (registro, capacità) | Codice di `qursor-core` | — | Le CLI sono installate sull'host |
| Transcript | File del provider sull'host (`~/.claude/projects`, `~/.codex/sessions`) | Indice in `qursor-core` dell'host (oggi nell'app) | L'indice remoto è dopo l'MVP |
| Scheduled job (routine) | DB + scheduler di `qursor-core` dell'host | — | Oggi lo scheduler è nell'app: va spostato |
| Approval (delega, policy) | Coda in `qursor-core` dell'host | — | Decide un umano da qualsiasi client; vince la prima risposta; scade al riavvio del core |
| Credential (login dei provider) | File delle CLI sull'host, dell'utente | — | Qursor non li legge e non li copia (termini Anthropic, [11a](11a-providers-and-licenses.md)) |
| Credential (SSH dal server) | Vault di `qursor-core` dell'host | — | Chiave in file 0600 o master password |
| Execution event | Eventi Herdr (`created`, `finished`, `lost`, ...) | `qursor-core` li traduce in eventi v1 con numero di sequenza | |

## Separazione dei componenti del brief

| Componente | Responsabilità del brief | Giudizio |
|---|---|---|
| Qursor IDE | Human-agent interface | Sì |
| Qursor Core | Agent control plane | Sì, ed è dove sta il valore (policy, approvazioni, deleghe, routine) |
| Herdr | Execution infrastructure | Sì, con versione fissata e uscita verso C |
| Continuum | Persistent agent environments | Oggi è `qursor-core` + Herdr su un host, più l'installazione ([12](12-deployment-strategy.md)). Diventa un componente proprio solo quando servono ambienti creati e distrutti (driver alla Orca) |
| Aleph | Agent-native programming | Fuori dallo scopo di questa revisione |
