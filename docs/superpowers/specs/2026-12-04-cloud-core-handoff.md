# Fase 2: `qursor-core` su un server — handoff

Data: 2026-12-04. Stato: appunti per il design, **nessuna decisione presa**.
Parte da `2026-11-26-local-core-design.md` (fase 1, §7 "Regole per la fase 2") e
dai piani 1-3 già chiusi. Serve a chi apre il brainstorming della fase 2.

**Riferimento: Paseo funziona** (github.com/getpaseo/paseo, daemon sul server e
client desktop/mobile/web). Regola del proprietario: nei dubbi si fa come Paseo.
Ogni scelta qui sotto va confrontata con quello che Paseo fa già in produzione; se
ce ne discostiamo, va scritto perché.

## Cosa c'è già (fase 1, piani 1-3)

- Protocollo WebSocket con `hello` + segreto obbligatorio anche in loopback,
  `server_info { hostId, … }`, schemi solo in aggiunta, capability per client.
- Frame binari per il terminale, snapshot (vt100) a blocchi, slot per connessione,
  ping/pong e chiusura per inattività.
- Renderer: un client per host (`coreClient(hostId)`), sessioni con campo `host`
  (oggi sempre `local`).
- Il core non manda mai "apri questo file locale" al client (regola 7.1).
- Sospensione delle sessioni inattive nel core (ADR-0128), `suspended.json`,
  `core.suspendAll` (usato dagli aggiornamenti, piano 3).
- Il core sopravvive all'app solo su Windows (ADR-0130); su macOS/Linux no (#16).

## Cosa fa Paseo (da confermare sulle pagine non lette)

Letti: README, `docs/architecture.md`, `docs/relay-endpoint-security.md`,
`SECURITY.md`, `docs/connected-hosts.md`, `docs/docker.md`,
paseo.sh/docs/connectivity. **Non letti:** `docs/protocol-compatibility.md`,
`docs/terminal-worker.md`, `docs/hub.md`, paseo.sh/docs/updates e /security,
il repo `paseo-relay`.

- **Come il client raggiunge il daemon**, quattro strade:
  - diretto: il daemon ascolta su `127.0.0.1:6767` di default; su `0.0.0.0` la
    sicurezza è a carico di chi lo gestisce;
  - relay: il daemon si collega in uscita, quindi nessuna porta aperta sul server;
    il relay non è fidato e il traffico è cifrato end-to-end (Noise NK, chiave
    statica del daemon);
  - tunnel SSH verso un daemon già acceso, che Paseo non installa né avvia;
  - Tailscale/VPN.
- **Pairing:**
  - coppia di chiavi Curve25519 persistente sul daemon;
  - QR o link con la chiave pubblica nel fragment dell'URL, da trattare come una
    password;
  - password opzionale (bcrypt);
  - l'app lega ogni host salvato alla sua chiave e avvisa se cambia ("Host identity
    changed").
- **Daemon sul server:**
  - `npm i -g @getpaseo/cli`, oppure l'immagine Docker (utente non root,
    `0.0.0.0:6767`);
  - i PTY girano in un **terminal worker** staccato, che sopravvive a riavvii,
    crash e aggiornamenti del daemon;
  - service file e comportamento a vuoto non sono documentati nelle pagine lette.
- **File, git e workspace passano tutti dal daemon** (RPC `checkout_*`,
  `listDirectory`). Il client mobile/web non ha accesso diretto al disco. Il client
  agisce con i permessi dell'utente del daemon; solo i segreti in `$PASEO_HOME` sono
  rifiutati.
- **Credenziali degli agenti:** Paseo non le gestisce. Gli agenti girano come utente
  del daemon con i loro login (`~/.claude`, `~/.codex`); in Docker il login si fa
  con `docker exec … claude`.
- **Più host:**
  - nel client, host salvati, route per host (`/h/<serverId>/…`) e stato per host;
  - nella CLI, `--host ssh://…`;
  - un daemon può registrarne un altro ("connected hosts").
- **Versioni:** schemi WebSocket solo in aggiunta, nuovi valori enum dietro
  capability. Il flusso di aggiornamento visto dall'utente non è stato letto.
- **Push:** esistono token push per il mobile; come vengono consegnate le notifiche
  non è documentato nelle pagine lette.

## Step proposti

1. **Prova rapida (spike):** il `qursor-core` di oggi su una macchina Linux e l'app
   collegata via tunnel SSH, a mano. Obiettivo: l'elenco di cosa si rompe, non
   codice da tenere.
2. **Design della fase 2** (brainstorming) con i risultati della prova e le
   decisioni aperte sotto.
3. **Core come servizio Linux:**
   - build senza tray (feature `tray` spenta);
   - sempre acceso, nessun `--parent-pid`, nessuno spegnimento quando resta senza
     client;
   - service file di systemd;
   - prerequisito **#12**: su Linux, fermare una sessione deve uccidere l'intero
     gruppo di processi.
4. **Il core autonomo sui suoi dati:**
   - le migrazioni del DB oggi le fa solo l'app (design §5): sul server le deve fare
     il core;
   - il vault (ADR-0106) sul server non ha un portachiavi di sistema.
5. **App con più host:**
   - elenco host nelle impostazioni, pairing, scelta dell'host all'avvio di una
     sessione;
   - host visibile sulla tab, connessione e riconnessione per host;
   - stato "host irraggiungibile".
6. **Il blocco più grosso: ciò che l'app legge dal disco passa dal core
   dell'host.** File, git, worktree, elenco sessioni e indicizzatore, ricerca,
   usage, Project Intelligence, bridge IDE (`openFile` di un file remoto). Paseo fa
   tutto dal daemon: è la stessa scelta.
7. **Ciò che oggi gira solo con l'app aperta:**
   - lo scheduler delle routine va spostato nel core;
   - le conferme di delega restano in coda nel core (§5b);
   - le notifiche con l'app chiusa restano alla fase mobile/push.
8. **Setup del server:** repository clonati, login di Claude/Codex/OpenCode, chiavi
   API (come Paseo: sono dell'utente del server, non le tocchiamo).
9. **Versioni tra app e core remoto**, che si aggiornano in momenti diversi:
   - adattatore del protocollo precedente;
   - migrazioni solo additive (#23);
   - chi aggiorna il core sul server, e come.
10. **Misure in rete** contro `specs/10-performance.md`: tasto→eco, throughput,
    snapshot con latenza reale.

Divisione in piani, come in fase 1: core sul server (3-4), app multi-host (5),
operazioni sul disco via core (6, il più lungo), resto (7-10).

## Decisioni aperte (dubbi)

- **Trasporto.**
  - Tunnel SSH: il core ha già `russh`, non apre porte e non richiede certificati,
    ma serve un accesso SSH.
  - TLS diretto con pairing.
  - Relay cifrato end-to-end come Paseo: serve anche per il telefono, ma è un
    servizio da gestire, o quello di Paseo è riusabile?
  - Paseo li offre tutti; quale per primo?
- **Pairing e identità dell'host:** basta il segreto di oggi, o serve una coppia di
  chiavi con identità fissata (come Paseo)? Senza identità fissata, un tunnel
  dirottato non si nota.
- **Terminal worker staccato.** In fase 1 è stato rimandato (approccio C). Paseo ce
  l'ha, ed è ciò che fa sopravvivere i PTY agli aggiornamenti del daemon. Sul server
  rende inutile gran parte di #23. Va fatto adesso?
- **Un DB per host?** L'app oggi ha `factorai.db` locale e il core lo condivide.
  Con un host remoto ci sono due DB: cosa resta all'app (progetti, impostazioni,
  layout) e cosa va all'host (sessioni, routine, deleghe, worktree)? Un progetto
  appartiene a un host o può stare su più host?
- **Identità del progetto:** oggi è un percorso locale. Sul server il progetto è
  "percorso su host X": cosa cambia in ID, sidebar, preferiti.
- **Vault sul server:** master password inviata a ogni connessione? Chiave in un
  file con permessi 0600 (come il keypair di Paseo)? Le connessioni SSH dal server
  verso altri server ne hanno bisogno.
- **Più utenti o un utente solo?** Paseo assume un utente per daemon, con i
  permessi di quell'utente. Seguirlo, e scriverlo.
- **Sospensione sul server:** ha senso? La regola "nessuna finestra = sempre
  invisibile" sospenderebbe tutto dopo il timer. Su un server sempre acceso forse
  conviene un timer diverso o nessuno.
- **SSH dal core sul server:** le tab SSH e il terminale prestato all'agente partono
  dal server, non dal PC. Va detto all'utente.

## Problemi da tenere sotto controllo

- **Sicurezza:**
  - con il core raggiungibile dalla rete, chi ha il segreto ha una shell come utente
    del server;
  - mai `0.0.0.0` senza TLS o tunnel;
  - il controllo dell'header `Origin` di oggi ammette solo la webview Tauri e client
    senza Origin; con un client web va rivisto;
  - i segreti non vanno né in log né in argv (regola già in vigore).
- **I file del core sono leggibili dagli agenti:** gli agenti girano come lo stesso
  utente e possono leggere `core.json` e il segreto. Paseo lo dichiara come limite
  noto; noi dobbiamo almeno scriverlo.
- **Latenza:** tasto→eco oggi si misura in loopback; in rete conta l'RTT. Serve
  l'eco locale? Paseo non lo fa, per quanto letto.
- **Riconnessione su rete instabile:**
  - backoff, snapshot alla ripresa, niente doppioni;
  - la soglia di 4/8 MiB per client lento, pensata per il loopback, va ritarata;
  - un portatile che va in sospensione.
- **Path assoluti e separatori:** client Windows e server Linux. Oggi molti
  percorsi passano come stringhe del sistema locale; la regola 7.1 lo copre solo in
  parte.
- **Lockfile del bridge IDE (`~/.claude/ide`)** sul server: `openFile` deve aprire
  il file remoto nell'app, non sul disco del PC.
- **Hook http di Claude Code:** puntano al core sulla stessa macchina degli agenti,
  quindi sul server funzionano. Va verificato con l'header Authorization letterale.
- **Costi e risorse sul server:** la memoria per terminale (vt100 + 5000 righe di
  scrollback) moltiplicata per il numero di sessioni sempre accese.
- **Aggiornamento del core remoto senza perdere sessioni:** senza terminal worker o
  #23, ogni aggiornamento del server ferma tutto.

## Verifiche da fare

- [ ] Leggere le pagine di Paseo non lette: `protocol-compatibility.md`,
      `terminal-worker.md`, `hub.md`, paseo.sh/docs/updates e /security, il repo
      `paseo-relay` (riusabile?).
- [ ] Contare tutto ciò che l'app legge direttamente dal disco (comandi Tauri su
      file, git, indicizzatore, usage, intelligence): misura lo step 6.
- [ ] Spike: il core su Linux via tunnel SSH. Controllare:
      - snapshot e riaggancio;
      - tasto→eco con RTT reale;
      - hook http;
      - bridge IDE;
      - suspend/resume.
- [ ] Il core avviato senza app su Linux: migrazioni, vault, cosa manca all'avvio.
- [ ] Build del core per `x86_64-unknown-linux-gnu`/musl senza tray: dipendenze
      native (GTK non deve servire).
- [ ] Hook di Claude Code sul server: `SessionStart` non arriva via http (già
      visto); il resto funziona uguale?
- [ ] Più client sullo stesso terminale via rete: resize, l'ultimo che interagisce
      vince.
- [ ] Budget di `specs/10-performance.md` misurato in rete.

## Issue collegate

- **#12:** uccidere il gruppo di processi su Unix. Prerequisito.
- **#16:** sopravvivenza su macOS/Linux; ne condivide la parte Linux.
- **#23:** aggiornamenti senza fermare le sessioni; sul server pesa di più.
- **#24:** test `client.test.ts` instabili; la riconnessione sarà più testata in
  fase 2.
