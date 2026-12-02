# qursor-core, piano 2 di 3: le sessioni sopravvivono all'app — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** su Windows, chiudendo l'app con sessioni vive il proprietario sceglie "Leave them running" o "Stop all". Con la prima, il core resta acceso con un'icona nella tray. Riaprendo l'app, ogni sessione torna nella sua tab con lo schermo com'era e prosegue dal vivo.

**Architecture:** ogni terminale ha nel core uno schermo `vt100` alimentato dallo stesso flusso che va ai client. `terminal.attach` con `snapshot: true` manda lo schermo serializzato (frame 4/5/6) e iscrive il client nella stessa sezione critica del fan-out, così non ci sono buchi né doppioni. Il ciclo di vita del core cambia solo su Windows:
- il core non muore più con l'app né con l'ultimo client;
- esce da solo quando non ha né client né PTY vivi;
- l'unico kill è "Stop all".

La tray vive in un thread del core con il suo message loop. Le richieste che oggi si perdono senza client (avvio di sessioni, conferme) restano in coda e si ripropongono al primo client.

**Tech Stack:** Rust (qursor-core, tokio, `vt100` 0.18 già in uso, `tray-icon` già nel lockfile tramite Tauri), React/TS (xterm, Zustand), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-26-local-core-design.md` (§1, §2, §3 frame snapshot, §4 stato schermo, §5a vault, §5b, §7 regole 5–7) e, per la sospensione, `docs/superpowers/specs/2026-12-01-session-suspend-design.md`.

## Scelte rispetto al design (da approvare insieme al piano)

1. **Sopravvivenza solo su Windows** in questo piano. La tray dell'app è già solo Windows (`apps/desktop/src-tauri/Cargo.toml:90-92`), e la sospensione è solo Windows finché c'è la #12. Senza tray, l'anti-obiettivo "agenti dimenticati" vieta di lasciare sessioni accese. Su macOS e Linux resta tutto come oggi: il dialogo ha solo "Stop all", e la grazia di 10 s, il parent-watch e il kill restano.
2. **Niente numeri di revisione.** Snapshot e iscrizione avvengono nel core nella stessa sezione critica del fan-out (lo stesso lock che alimenta lo schermo e i client). Così è garantito per costruzione che non ci siano buchi né doppioni; Paseo ha bisogno delle revisioni perché ha due processi.
3. **Niente risincronizzazione a 4 MiB.** Un client lento oltre 8 MiB viene chiuso come oggi, e alla riconnessione riceve lo snapshot. Il caso a 4 MiB è coperto da quello a 8 MiB.
4. **Aggiornamento dell'app = Stop all.** L'installer ferma il core installato (`windows/hooks.nsh`, `QURSOR_STOP_INSTALLED_CORE`), quindi chi aggiorna perde le sessioni vive. Il dialogo di riavvio dell'updater resta quello di oggi e lo dice. La copia per versione, che lo risolve, è il piano 3.
5. **Le sessioni sospese sopravvivono al core.** L'insieme delle sospese si salva in `<data_dir>/core/suspended.json` e si rilegge all'avvio. È la regola 7 del design: "al rientro le tab sospese ripartono al focus" anche se il core nel frattempo è uscito.
6. **Le attese degli agenti restano a 600 s.** Avvio di sessioni, deleghe e conferme di policy restano in coda nel core e si ripropongono al primo client. Lo strumento dell'agente però non aspetta più dei 600 s di oggi (`APPROVAL_TIMEOUT`, `CONFIRM_TIMEOUT`): una chiamata MCP che aspetta ore non è realistica. Dopo il timeout si rifiuta, come oggi.
7. **Schermo con 10.000 righe di storia**, come dice il design. La memoria per terminale si misura e si scrive in `specs/10-performance.md`. Se supera 32 MiB per terminale si scende a 5.000 e lo si scrive.

## Global Constraints

- Il crate `qursor-core` non dipende da `tauri`. La tray sta dietro la feature Cargo `tray`, che dipende da `tray-icon` e si abilita solo con `scripts/build-core.mjs --bundle` su Windows.
- Frame binario `opcode u8 | slot u16 BE | payload`. Opcode nuovi:
  - `4 SnapshotBegin`, payload vuoto;
  - `5 SnapshotData`, payload ≤ 64 KiB;
  - `6 SnapshotEnd`, payload vuoto.
  Vanno per lo slot prima di qualsiasi `Output` dopo un attach con snapshot.
- `protocolVersion` resta `1`: i frame 4–6 arrivano solo a chi chiede `snapshot: true`.
- `specs/10-performance.md` P1: **nessun xterm del pool viene distrutto, staccato o ricreato.** Lo snapshot si scrive in un xterm appena creato dal pool, mai in uno che ha già contenuto.
- Testi dell'interfaccia in inglese, come il resto dell'app.
- Niente `unwrap()` fuori da setup e test. Niente catch che inghiotte, niente default che nasconde un errore. Nessun segreto nei log.
- Su Windows il core resta acceso solo se ha PTY vivi (sospese escluse) o client connessi. Altrimenti esce dopo `IDLE_EXIT = 30 s`.
- Impostazione `quitSessions` (TS) / `"quit.sessions"` (SQLite): `ask` (default, riga assente) | `keep` | `stop`.

## Review Focus

1. **L'app viene uccisa da Gestione attività mentre una sessione lavora** (nessun dialogo): su Windows la sessione continua, la tray compare, e riaprendo l'app la tab torna con lo schermo. Test nel Task 4 (`parent_death_keeps_live_terminals_on_windows`) e nel Task 10 (prova reale).
2. **Uno schermo con un TUI a schermo pieno, cursore nascosto o modalità mouse attiva** (per esempio `less` o il dialogo di permesso di Claude): lo snapshot riproduce cursore e modalità, e il primo tasto dopo il riaggancio va dove andava prima. Test nel Task 1 (`snapshot_restores_cursor_and_modes`).
3. **Output continuo durante il riaggancio** (un build che stampa): niente righe doppie né mancanti al confine tra snapshot e flusso dal vivo. Test nel Task 2 (`attach_with_snapshot_has_no_gap_or_duplicate_under_load`).
4. **Ricaricare la webview** (reload): gli xterm del pool vengono ricreati, quindi lo snapshot è giusto. Una riconnessione del socket senza reload non deve invece ridisegnare due volte lo stesso schermo. Test nel Task 3 (`reconnect_does_not_request_a_snapshot`).
5. **"Leave them running" con un vault a master password sbloccato:** all'ultima app che si scollega il vault si richiude, e le connessioni SSH già aperte restano. Test nel Task 7.

---

### Task 1: Uno schermo per terminale nel core

**Files:**
- Create: `crates/qursor-core/src/services/screen.rs`
- Modify: `crates/qursor-core/src/services/terminal.rs`: `TerminalHandle` (~:701), il lettore `spawn_reader` (~:2733) e il flusher (~:2824-2931), `services/mod.rs`
- Modify: `specs/10-performance.md` § P9 (memoria per terminale, throughput)

**Interfaces:**
- Produces:
  - `pub struct Screen` con `pub fn new(rows: u16, cols: u16) -> Self`, `pub fn feed(&mut self, bytes: &[u8])`, `pub fn resize(&mut self, rows: u16, cols: u16)` e `pub fn snapshot(&self) -> Vec<u8>`. Lo snapshot è la sequenza di byte che, scritta in un terminale vuoto delle stesse dimensioni, riproduce storia, schermo, cursore, modalità di input e mouse, titolo. Usa i `*_formatted` di `vt100`: `contents_formatted` con le righe di storia, `input_mode_formatted`, `cursor_state_formatted`, `title_formatted`;
  - `pub const SCROLLBACK: usize = 10_000;`;
  - campo `TerminalHandle::screen: Mutex<Screen>`, alimentato con gli stessi byte, nello stesso ordine, che vanno al coalescer, e ridimensionato con il PTY.

- [ ] **Step 1: test che falliscono** in `screen.rs`:
  - `snapshot_reproduces_text_and_scrollback`: 12.000 righe numerate in uno schermo 24×80. Lo snapshot scritto in un nuovo `vt100::Parser` 24×80 con `SCROLLBACK` mostra le ultime 24 righe uguali e la storia che parte dalla riga 12.000-10.000-24;
  - `snapshot_restores_cursor_and_modes`: `ESC[?25l`, `ESC[?1000h`, `ESC[?2004h` e il cursore a (5,10) si ritrovano nel parser di destinazione;
  - `snapshot_of_alternate_screen_stays_on_it`.
- [ ] **Step 2:** `cargo test -p qursor-core screen::` → FAIL.
- [ ] **Step 3:** implementare `Screen` e collegarlo al lettore e al resize.
- [ ] **Step 4:** test verdi.
- [ ] **Step 5: misure.** Rieseguire `crates/qursor-core/tests/pty_throughput.rs` (`--ignored --release`, mediana di 3) e scrivere in P9 il confronto con la baseline del piano 1. Il throughput non deve peggiorare più del 5%: se sì, fermarsi e riportarlo. Aggiungere un test `#[ignore] screen_memory_with_full_history` che stampa i byte di memoria per terminale con 10.000 righe a 200 colonne, e scriverli in P9. Scelta 7: oltre 32 MiB si scende a 5.000.
- [ ] **Step 6:** commit `feat(core): every terminal keeps its screen for a snapshot`.

### Task 2: Attach con snapshot

**Files:**
- Modify: `crates/qursor-core/src/protocol/frame.rs` (Op 4–6: `decode` li accetta, payload vuoto per 4 e 6, ≤ 64 KiB per 5)
- Modify: `crates/qursor-core/src/server/mod.rs` (`terminal.attach` ~:428), `server/client.rs` (`attach` ~:91), il fan-out `WsSink::emit` (~:93-119)
- Modify: `apps/desktop/src/lib/core/frames.ts` (`Op` con 4–6) e `frames.test.ts` (vettore condiviso aggiornato)
- Test: `crates/qursor-core/tests/core_ws.rs`

**Interfaces:**
- Consumes: `Screen::snapshot` (Task 1).
- Produces: RPC `terminal.attach { terminalId, snapshot?: bool }` → `{ slot }`. Con `snapshot: true`, prima della risposta il client riceve sullo slot `SnapshotBegin`, uno o più `SnapshotData` e `SnapshotEnd`, e da lì solo `Output`. La sezione critica è unica e copre `screen.snapshot()` e l'inserimento del client fra i destinatari del terminale: deve essere lo stesso lock sotto cui il flusher alimenta lo schermo e chiama il fan-out. Scelta 2.

- [ ] **Step 1: test che falliscono:**
  - unità in `frame.rs`: round-trip di 4/5/6; un `SnapshotData` di 64 KiB + 1 → errore;
  - integrazione in `core_ws.rs`:
    - `attach_with_snapshot_returns_the_screen`: shell che fa echo di `hello`, secondo client con `snapshot: true` → il testo ricostruito dai frame 5 contiene `hello`;
    - `attach_with_snapshot_has_no_gap_or_duplicate_under_load`: il PTY stampa righe numerate senza sosta (`for /L` su Windows, `seq` su Unix); un secondo client si aggancia a metà; snapshot più output dal vivo, passati in un `vt100::Parser`, danno una sequenza di numeri contigua, senza ripetizioni.
- [ ] **Step 2:** `cargo test -p qursor-core --test core_ws attach_with_snapshot` → FAIL.
- [ ] **Step 3:** implementare.
- [ ] **Step 4:** test verdi, più `pnpm --filter @factorai/desktop test frames`.
- [ ] **Step 5:** commit `feat(core): attach can start with a screen snapshot`.

### Task 3: Il renderer chiede lo snapshot per un xterm nuovo

**Files:**
- Modify: `apps/desktop/src/lib/core/client.ts` (`attach` ~:29-31, riaggancio ~:138, gestione frame 4–6)
- Modify: `apps/desktop/src/components/terminal/Terminal.tsx` (`attachStream` ~:887, ramo `adopted` ~:1146)
- Test: `apps/desktop/src/lib/core/client.test.ts`, `tests/smoke/` (mock in `apps/desktop/src/lib/core/mock.ts`)

**Interfaces:**
- Consumes: `terminal.attach { snapshot }`, frame 4–6 (Task 2).
- Produces: `CoreClient.attach(terminalId, onData, opts?: { snapshot?: boolean })`.

Regole:
- i byte di `SnapshotData` arrivano a `onData` come l'output normale, nell'ordine;
- `snapshot: true` solo quando l'xterm del pool non ha mai ricevuto byte, cioè all'adozione di un terminale vivo dopo avvio o reload;
- il riaggancio automatico dopo la caduta del socket (`client.ts` ~:138) non chiede mai lo snapshot: l'xterm ha già lo schermo;
- uno spawn nuovo non chiede lo snapshot.

- [ ] **Step 1: test che falliscono** in `client.test.ts`:
  - `adopted_terminal_attaches_with_snapshot_and_writes_it_first`;
  - `reconnect_does_not_request_a_snapshot`.
  - Smoke: il mock risponde a `terminal.attach {snapshot:true}` con un frame 5 `"restored screen"`; una tab adottata mostra `restored screen`.
- [ ] **Step 2:** `pnpm --filter @factorai/desktop test client` → FAIL.
- [ ] **Step 3:** implementare.
- [ ] **Step 4:** unit verdi, poi lo smoke nuovo da solo: `pnpm e2e tests/smoke/<file>`.
- [ ] **Step 5:** commit `feat(desktop): an adopted terminal shows its screen as it was`.

### Task 4: Il core non muore con l'app (Windows)

**Files:**
- Modify: `crates/qursor-core/src/server/mod.rs`: `watch_parent` (~:177), `arm_grace` (~:285), `left` (~:275), `shutdown` (~:303), costanti (~:42-48)
- Modify: `crates/qursor-core/src/bin/qursor-core.rs` (solo se serve per `--parent-pid`)

**Interfaces:**
- Produces:
  - `pub fn lifecycle_on_idle(live_ptys: usize, clients: usize, keep_alive: bool) -> Idle`, con `pub enum Idle { Stay, ExitAfter(Duration), KillAndExit }`, come funzione pura;
  - `IDLE_EXIT = 30 s`.

Regole:
- **Windows** (`keep_alive = cfg!(windows)`):
  - la morte del parent e l'ultimo client scollegato non uccidono più nulla;
  - con 0 PTY vivi (sospese escluse) e 0 client per `IDLE_EXIT`, il core esce;
  - con PTY vivi resta acceso.
- **Altre piattaforme:** invariato rispetto a oggi (grazia 10 s, kill, uscita; parent-watch → shutdown).
- `core.shutdown { keepTerminals: false }` resta il kill. `keepTerminals: true` resta un errore: "Leave them running" è semplicemente l'app che esce.

- [ ] **Step 1: test che falliscono:**
  - unità `lifecycle_on_idle`: tabella con i casi delle due piattaforme;
  - integrazione in `core_ws.rs`, `#[cfg(windows)]`:
    - `parent_death_keeps_live_terminals_on_windows`: core avviato con `--parent-pid` di un processo finto che termina; un PTY `sleeper` resta vivo e un nuovo client lo vede in `terminal.list`;
    - `an_empty_core_exits_after_idle`: con `IDLE_EXIT` impostabile solo nei test via `Config`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** implementare.
- [ ] **Step 4:** `cargo test -p qursor-core`, verde.
- [ ] **Step 5:** commit `feat(core): on Windows the core outlives the app while it has sessions`.

### Task 5: Dialogo di chiusura B con "Remember my choice"

**Files:**
- Modify: `apps/desktop/src-tauri/src/lib.rs`: `quit_decision` (~:528-575), `on_window_event` (~:317-373)
- Modify: `apps/desktop/src-tauri/src/commands/terminal.rs` (`app_quit_confirmed` ~:20) e un nuovo comando `app_quit_keep`
- Modify: `apps/desktop/src/components/dialog/QuitConfirm.tsx`, `apps/desktop/src/lib/quitConfirm.ts`
- Modify: `crates/qursor-core/src/models/mod.rs` (`SettingKey::QuitSessions` → `"quit.sessions"`), `packages/types/src/index.ts` (`'quitSessions'`), `apps/desktop/src/lib/settingsDraft.ts` e `components/settings/SettingsModal.tsx` (sezione `sessions`)
- Modify: `apps/desktop/src/components/layout/RestartConfirm.tsx` (solo il testo, scelta 4)

**Interfaces:**
- Produces:
  - `quit_decision(fresh: bool, live_agents: usize, remembered: QuitSessions, keep_supported: bool) -> QuitDecision`;
  - `enum QuitDecision { Ask { stale: bool }, Keep, Stop }`;
  - `enum QuitSessions { Ask, Keep, Stop }`, letto dalla tabella `settings`.

Regole:
- con `live_agents == 0` → `Stop` (le shell del footer si chiudono);
- con agenti vivi e `remembered = Keep` → `Keep` (solo se `keep_supported`, cioè Windows; altrimenti `Ask`);
- con `remembered = Stop` → `Stop`;
- `Ask` → dialogo;
- dati vecchi (`!fresh`) → sempre `Ask { stale: true }`;
- `Keep` = l'app esce senza `core.shutdown`;
- `Stop` = `core.shutdown { keepTerminals: false }` e uscita, come oggi.

Il dialogo ha questo testo:
- titolo: "Quit Qursor IDE?";
- descrizione su Windows: "<N> agent sessions are still open. Leave them running in the background, or stop them all?", al singolare con una sola sessione. Altrove: la frase e il bottone di oggi;
- bottoni: **Leave them running** (solo Windows), **Stop all**, **Cancel**;
- casella "Remember my choice".

Con la casella spuntata, il bottone scelto scrive `quit.sessions`. In Impostazioni → Sessions la riga "When quitting with open sessions" ha le opzioni Ask / Leave them running / Stop all, e su macOS e Linux mostra solo Ask / Stop all. Il trigger passa da "agenti che lavorano" ad "agenti vivi" (ADR-0020 modificato nel Task 10).

Il riavvio dell'updater resta "Stop all" con il suo dialogo; il testo aggiunge "Updating stops all running sessions." (scelta 4).

- [ ] **Step 1: test che falliscono:**
  - Rust: la tabella di `quit_decision`, che sostituisce i test a ~:562-575;
  - TS: `quitConfirm.test.ts` per la frase singolare e plurale;
  - `settingsDraft.test.ts` per `quitSessions`;
  - uno smoke: `app:quit-requested` → tre bottoni, "Leave them running" invoca `app_quit_keep`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** implementare.
- [ ] **Step 4:** verdi (Rust del desktop crate, unit, smoke del file).
- [ ] **Step 5:** commit `feat: quitting asks to leave sessions running or stop them`.

### Task 6: La tray del core (Windows)

**Files:**
- Create: `crates/qursor-core/src/tray.rs` (`#[cfg(all(windows, feature = "tray"))]`)
- Modify: `crates/qursor-core/Cargo.toml` (feature `tray = ["dep:tray-icon"]`, alla stessa versione del lockfile), `scripts/build-core.mjs` (`--bundle` su Windows aggiunge `--features tray`), `server/mod.rs` (mostra e nasconde la tray), un'icona da `apps/desktop/src-tauri/icons/`

**Interfaces:**
- Produces:
  - `pub fn tray_label(active: usize, suspended: usize) -> String`, testata;
  - un thread `qursor-tray` con il suo message loop Win32 che possiede il `TrayIcon` e riceve comandi su un canale: `Show { active, suspended }`, `Hide`, `Quit`.

Regole:
- visibile solo quando nessun client `app` o `renderer` è connesso e ci sono PTY vivi o sospesi;
- etichetta "N active · M suspended" (testo inglese per i Global Constraints; il design dice "N attive · M sospese");
- voci del menu:
  - **Open Qursor IDE**: avvia `qursor-ide.exe` accanto all'eseguibile del core; il piano 3 la cambierà;
  - **Stop all and quit**: lo `shutdown` di oggi;
- si aggiorna a ogni cambio di conteggio e al più ogni 30 s.

- [ ] **Step 1: test che falliscono:** `tray_label(1, 0) == "1 active"`, `tray_label(2, 3) == "2 active · 3 suspended"`, `tray_label(0, 1) == "1 suspended"`, e la regola di visibilità come funzione pura `tray_visible(clients, live, suspended) -> bool`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** implementare.
- [ ] **Step 4:** verdi.
  - `cargo build -p qursor-core --features tray` su Windows.
  - `cargo build -p qursor-core` senza feature deve restare valido.
  - `cargo tree -p qursor-core | grep -i tauri` deve restare vuoto.
- [ ] **Step 5:** commit `feat(core): a tray icon says how many sessions are running while no app is open`.

### Task 7: Nessun client connesso: code, IDE e vault

**Files:**
- Modify:
  - `crates/qursor-core/src/server/mod.rs`: `joined`/`left` (~:264-282) e la riproposizione al join;
  - `services/terminal.rs`: `on_session_start` (~:967), la coda;
  - `services/agent_policy.rs`: `Confirmations`, elenco dei pending;
  - `services/agent_tools/delegations.rs`: evento al join;
  - `services/ide/protocol.rs`: `openFile` ~:306.
- Test: unità nei moduli e `crates/qursor-core/tests/core_ws.rs`

**Interfaces:**
- Produces:
  - `TerminalManager::pending_session_starts(&self) -> Vec<SessionStart>`, svuotata all'invio;
  - `Confirmations::pending(&self) -> Vec<AgentTerminalConfirm>`.
- Al join di un client `renderer`, il core gli rimanda:
  - gli avvii di sessione in coda;
  - le conferme di policy ancora in attesa;
  - un `DelegationsChanged` per ogni progetto con deleghe pendenti.

Regole:
- **avvio di sessione** senza client `renderer` → in coda invece che perso;
- **timeout** invariati (scelta 6);
- **bridge IDE**: `openFile` senza client risponde con l'errore "No editor is connected";
- **vault**: quando l'ultimo client `app` o `renderer` si scollega e il vault ha una master password, si chiama `vault.lock()`. Le connessioni SSH aperte restano.

- [ ] **Step 1: test che falliscono:**
  - `session_start_without_a_client_is_delivered_to_the_next_one`;
  - `pending_policy_confirmation_is_reannounced_on_join`;
  - `open_file_without_a_client_is_an_error`;
  - `vault_relocks_when_the_last_app_leaves`, con una master password impostata nel test.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** implementare.
- [ ] **Step 4:** verdi.
- [ ] **Step 5:** commit `feat(core): with no app connected, requests wait and the vault relocks`.

### Task 8: Sospensione ad app chiusa

**Files:**
- Modify: `crates/qursor-core/src/server/mod.rs` (il tick ~:200-232), `services/terminal.rs` (`suspended_sessions`, salvataggio e caricamento), `bin/qursor-core.rs` (il percorso in `Config`)

**Interfaces:**
- Produces: `<data_dir>/core/suspended.json`, un array di `SuspendedSession` (camelCase). Si scrive con tempfile e persist a ogni modifica dell'insieme e si legge all'avvio del core. Un file illeggibile si rinomina in `suspended.json.bad` con un `warn!`: non è un default silenzioso, e le tab tornano come F16.

Regole:
- **tab mostrata**: nessuna regola nuova. Dal fix a83c089 la condizione 6 è "la tab è mostrata in una finestra", e un client che si scollega toglie la visibilità di tutte le sue tab (`server/client.rs` ~:220). Ad app chiusa la condizione è quindi già falsa; il test qui sotto la fissa;
- **conteggio per l'uscita a vuoto**: le sospese non contano come PTY vivi (Task 4);
- **una sola fonte di verità**: `terminal.suspended` restituisce l'insieme caricato.

- [ ] **Step 1: test che falliscono:**
  - `suspended_set_survives_a_core_restart`: si scrive, si crea un nuovo manager sullo stesso data dir e la sessione è ancora lì;
  - `a_shown_tab_is_suspendable_once_its_client_disconnects`;
  - `an_unreadable_suspended_file_is_set_aside`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** implementare.
- [ ] **Step 4:** verdi.
- [ ] **Step 5:** commit `feat(core): suspended sessions are remembered across core restarts`.

### Task 9: L'app ritrova il core

**Files:**
- Modify: `apps/desktop/src-tauri/src/core_link.rs` (spawn ~:403-453: niente `--parent-pid` su Windows; il riuso del core esistente ~:120-160 resta)
- Modify: `apps/desktop/src/routes/__root.tsx` (adozione ~:94-122)

Regole:
- **Su Windows l'app non passa `--parent-pid`**: è il core a decidere quando uscire (Task 4). Su macOS e Linux resta come oggi.
- **Riapertura**: `terminal.list` → adozione, che userà lo snapshot del Task 3. `terminal.suspended` → tab sospese che riprendono al focus. Le tab persistite di sessioni né vive né sospese restano F16.
- **Tab mancanti**: un terminale vivo adottato la cui tab non esiste più nello store (chiusa prima, o una delega) si apre come tab nella posizione di oggi per le sessioni adottate. Il builder verifica il comportamento attuale e lo conserva.

- [ ] **Step 1: test che fallisce:** il test Rust su `core_link` per gli argomenti di spawn per piattaforma, con una funzione pura `spawn_args(data_dir, parent_pid, windows: bool) -> Vec<OsString>`.
- [ ] **Step 2:** FAIL. **Step 3:** implementare. **Step 4:** verdi.
- [ ] **Step 5:** commit `feat(desktop): on Windows the app no longer ties the core to its own life`.

### Task 10: Documenti, gate completo, prova nella finestra vera

**Files:**
- Create: `specs/adr/0129-sessions-can-outlive-the-app.md`: supera ADR-0005 e Q10 di `specs/07-open-questions.md`, modifica ADR-0020 (trigger "agenti vivi", tre bottoni) e ADR-0106 (il vault si richiude all'ultima disconnessione)
- Modify: `specs/adr/0005-*.md` e `0020-*.md` (righe "Superseded by" e "Amended by"), `specs/01-architecture.md`, `specs/03-backend-rust.md` (frame 4–6, `terminal.attach {snapshot}`, ciclo di vita), `specs/05-features.md` (quit guard, tray), `specs/10-performance.md` (riaggancio < 100 ms con 10.000 righe, misurato), `docs/superpowers/specs/2026-11-26-local-core-design.md` (le sette scelte di questo piano, in una sezione "Esiti del piano 2"), `issues.md`

- [ ] **Step 1:** misurare il riaggancio: un test `#[ignore]` in `core_ws.rs` riempie 10.000 righe, poi misura dal `terminal.attach {snapshot:true}` all'ultimo frame 6. Deve stare sotto 100 ms; scriverlo in P9.
- [ ] **Step 2:** scrivere i documenti.
- [ ] **Step 3:** gate completo (skill `quality-gate`).
- [ ] **Step 4:** prova reale su Windows, con `scripts/build-core.mjs --bundle` e l'installer:
  - una sessione Claude che lavora, poi chiusura con "Leave them running": l'app esce, la tray mostra "1 active", il lavoro continua;
  - riapertura dalla tray: la tab torna con lo schermo e l'output prosegue;
  - chiusura con "Stop all" e "Remember my choice": la chiusura successiva non chiede;
  - kill dell'app da Gestione attività: sessione viva e tray presente;
  - sessione sospesa ad app chiusa: la tray mostra "1 suspended", alla riapertura la tab riprende al focus.
- [ ] **Step 5:** commit `docs: sessions can outlive the app (ADR-0129)`.
