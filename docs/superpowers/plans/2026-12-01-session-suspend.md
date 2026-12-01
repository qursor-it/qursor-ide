# Sospensione delle sessioni inattive — piano di implementazione

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** il core chiude una sessione Claude che ha finito ed è ferma da N minuti; la tab resta e la sessione riparte da sola con `--resume` quando la tab torna in primo piano.

**Architecture:** gli hook `http` di Claude Code chiamano una nuova route `/hooks` sul server MCP factorai che ogni sessione ha già. Il core tiene per terminale uno stato degli hook. Un timer del core applica la regola delle 8 condizioni, scritta come funzione pura, e sospende con il kill che esiste già, marcando l'uscita `suspended`. Il renderer tiene l'ultima schermata, riprende al focus e consegna i tasti digitati nel frattempo.

**Tech Stack:** Rust (qursor-core, tokio, serde_json, DashMap), React/TS (Zustand, xterm), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-01-session-suspend-design.md`

## Global Constraints

- Sospensione solo su Windows (`#[cfg(windows)]` sul timer); macOS/Linux invariati finché c'è la #12.
- Solo agente Claude, solo terminali `TerminalKind::Agent`. Codex, OpenCode, shell e SSH: mai.
- La route `/hooks` risponde sempre `200` con corpo vuoto e non decide mai nulla (niente `allow`/`deny`).
- Il payload degli hook non finisce mai nei log.
- Niente catch che inghiotte, niente default che nasconde un errore. Il token di sessione segue la stessa strada che `mcp_config_arg` (`agent_tools/server.rs:114`) già usa per `/mcp`, a meno che la prova del Task 1 non dica altro.
- Impostazione `sessionSuspendMinutes` (TS) / `"sessions.suspend_minutes"` (SQLite `settings`): intero, default `15`, `0` = mai.
- Il kill passa per `TerminalManager::signal` / `kill_process_tree` (`terminal.rs:3090`, `:553`).
- Le routine creano sempre un id di sessione nuovo (`routines.rs:1031`), quindi "una routine che scatta su una sessione sospesa" non può accadere. Nessun task la riguarda.

## Review Focus

1. **Permesso aperto da molto tempo, e il proprietario lontano più di N minuti:** la sessione non si sospende mai. Test nel Task 2 (`an_open_permission_blocks_forever`).
2. **`Stop` arriva mentre una domanda `AskUserQuestion` è ancora aperta** (ordine anomalo degli eventi): `Stop` chiude la richiesta, come dice la spec §2, ma solo un `Stop` che segue. Test nel Task 2 (`stop_closes_an_open_request`).
3. **Il titolo torna "lavora" senza un `UserPromptSubmit`** (permesso concesso, lo strumento parte): `turn_finished` e la richiesta aperta si azzerano. Test nel Task 2 (`working_title_resets_turn_and_requests`).
4. **Più finestre o renderer ricaricato mentre la sessione è sospesa:** la tab risulta ancora sospesa, non morta. Test nel Task 5 (`suspended_session_is_listed_until_respawned`) e nel Task 6 (adozione).
5. **Tasti premuti mentre la sessione riprende:** arrivano tutti, nell'ordine, una volta sola. Test nel Task 7 (`keys_typed_while_resuming_are_delivered_once`).

---

### Task 1: Prova degli hook (nessun codice di prodotto)

**Files:**
- Create: `C:\Users\gianm\AppData\Local\Temp\claude\…\scratchpad\hooks-probe\probe.mjs` (scratchpad, non nel repo)
- Modify: `docs/superpowers/specs/2026-12-01-session-suspend-design.md` (§ "Prima di tutto: una prova", esiti)

- [ ] **Step 1:** scrivere uno script Node che apre un server HTTP locale e registra metodo, path, header `authorization` e corpo di ogni richiesta. Poi avvia `claude --settings '<json>'` in un progetto usa-e-getta, con un blocco `hooks` di tipo `http` verso quel server per `Stop`, `UserPromptSubmit`, `PermissionRequest`, `PreToolUse`/`PostToolUse` (matcher `AskUserQuestion`), `Elicitation`, `ElicitationResult`, `Notification`. L'header è `"Authorization": "Bearer probe-token"` come valore letterale.
- [ ] **Step 2:** a mano, nella sessione: un prompt che finisce (→ `Stop`), un comando che chiede un permesso (→ `PermissionRequest`, il dialogo compare con risposta vuota), una domanda `AskUserQuestion`, un comando Bash in background (→ `Stop` con `background_tasks` non vuoto).
- [ ] **Step 3:** con un hook nel `~/.claude/settings.json` dell'utente (copia di backup prima, ripristino dopo), verificare che scattino sia il suo sia il nostro.
- [ ] **Step 4:** scrivere gli esiti nella spec: header letterale sì/no, somma sì/no, nomi esatti dei campi (`hook_event_name`, `background_tasks`, `session_crons`, `tool_name`, il campo che distingue il tipo di `Notification`). **Se l'header letterale o la somma falliscono: fermarsi e tornare dal proprietario.**
- [ ] **Step 5:** commit `docs: session suspend, hooks probe results`.

### Task 2: Stato degli hook e regola di sospensione (funzioni pure)

**Files:**
- Create: `crates/qursor-core/src/services/suspend.rs`
- Modify: `crates/qursor-core/src/services/mod.rs` (`pub mod suspend;`)

**Interfaces:**
- Produces:
  - `pub enum HookEvent { Stop { busy: bool }, UserPromptSubmit, RequestOpened, RequestClosed, Other }`;
  - `pub fn parse_hook(body: &str) -> Option<HookEvent>`: `None` se il JSON non è valido. `busy` vale `background_tasks` o `session_crons` non vuoti. `RequestOpened` per `PermissionRequest`, `PreToolUse` con `tool_name == "AskUserQuestion"`, `Elicitation` e `Notification` di tipo `permission_prompt`/`elicitation_dialog`. `RequestClosed` per `PostToolUse(AskUserQuestion)` e `ElicitationResult`. Nomi dei campi come da Task 1;
  - `#[derive(Default, Clone, Copy)] pub struct HookState { pub seen: bool, pub turn_finished: bool, pub open_request: bool, pub busy: bool }`;
  - `impl HookState { pub fn apply(&mut self, e: HookEvent); pub fn on_working(&mut self) }`;
  - `pub struct Candidate { pub claude_agent: bool, pub status: TerminalStatus, pub hooks: HookState, pub idle_ms: i64, pub on_screen: bool, pub in_delegation: bool, pub killed: bool }`;
  - `pub fn should_suspend(c: &Candidate, minutes: i64) -> bool`.

Regole di `apply`:
- ogni evento, `Other` compreso, mette `seen = true`;
- `Stop` → `turn_finished = true`, `open_request = false`, `busy = busy`;
- `UserPromptSubmit` → `turn_finished = false`, `open_request = false`;
- `RequestOpened` → `open_request = true`;
- `RequestClosed` → `open_request = false`.

`on_working` → `turn_finished = false`, `open_request = false`.

- [ ] **Step 1: test che falliscono** (`#[cfg(test)] mod tests` in `suspend.rs`, nello stile di `attention.rs`):
  - `parse_hook` su un payload `Stop` con `background_tasks: []` → `Stop{busy:false}`; con un elemento → `Stop{busy:true}`; con `session_crons` non vuoto → `busy:true`; `PreToolUse` con `tool_name:"Bash"` → `Other`; con `"AskUserQuestion"` → `RequestOpened`; corpo `"{"` → `None`;
  - `apply`, una riga per regola: `stop_closes_an_open_request`, `working_title_resets_turn_and_requests`, `prompt_reopens_the_turn`;
  - `should_suspend`: un candidato "tutto vero" con `minutes = 15`, `idle_ms = 15*60_000` → `true`. Poi un test per ogni condizione che la rende falsa: non Claude; `status != WaitingInput`; `!seen`; `!turn_finished`; `open_request`; `busy`; `idle_ms = 15*60_000 - 1`; `on_screen`; `in_delegation`; `killed`; `minutes = 0`. Più `an_open_permission_blocks_forever`: `open_request` con `idle_ms = i64::MAX` → `false`.
- [ ] **Step 2:** `cargo test -p qursor-core suspend::` → FAIL (il modulo non esiste).
- [ ] **Step 3:** implementare.
- [ ] **Step 4:** `cargo test -p qursor-core suspend::` → PASS.
- [ ] **Step 5:** commit `feat(core): hook state and the suspend rule as pure functions`.

### Task 3: Route `/hooks` sul server factorai di sessione

**Files:**
- Modify: `crates/qursor-core/src/services/agent_tools/server.rs` (`read_request` :190-215, `serve` :140-170, `start`)

**Interfaces:**
- Produces:
  - `pub type HookHandler = Arc<dyn Fn(&str) + Send + Sync>`;
  - `AgentToolsServer::start(handler: Handler, hooks: Option<HookHandler>)`. I chiamanti esistenti passano `None`, finché il Task 4 non passa il suo.

Regole:
- `read_request` restituisce anche il path;
- `POST /hooks` con token valido → chiama `hooks` in `spawn_blocking` e risponde `200` con `Content-Length: 0`;
- `POST /hooks` senza handler → `404`;
- `POST /mcp` invariato. Ogni altro path → `404`: oggi qualsiasi path raggiunge l'handler MCP (:225), e questo va chiuso;
- autenticazione e `MAX_BODY` come per `/mcp`, prima di qualsiasi lettura del corpo;
- nessun `tracing` del corpo.

- [ ] **Step 1: test che falliscono** in `mod tests` (:278), sul modello di `a_request_with_the_right_token_is_answered`:
  - `a_hook_with_the_right_token_reaches_the_hook_handler_and_gets_an_empty_200`: il corpo ricevuto è uguale a quello inviato, la risposta è `200` con corpo vuoto;
  - `a_hook_with_a_bad_token_never_reaches_the_handler` → `401`;
  - `a_hook_body_over_the_limit_is_refused` → errore e handler mai chiamato (copre anche il limite che oggi non ha test);
  - `an_unknown_path_is_404`.
- [ ] **Step 2:** `cargo test -p qursor-core agent_tools::server` → FAIL.
- [ ] **Step 3:** implementare.
- [ ] **Step 4:** `cargo test -p qursor-core agent_tools::server` → PASS.
- [ ] **Step 5:** commit `feat(core): the session tools server takes Claude Code hooks on /hooks`.

### Task 4: Gli hook nel `--settings` di ogni sessione Claude e lo stato sul terminale

**Files:**
- Modify: `crates/qursor-core/src/services/usage/statusline.rs` (`settings_arg` :250)
- Modify: `crates/qursor-core/src/services/terminal.rs`:
  - argv Claude ~1849-1897;
  - `TerminalHandle` :701;
  - avvio di `AgentToolsServer` ~1583-1600;
  - `set_status` :2964.

**Interfaces:**
- Consumes: `HookState`, `parse_hook` (Task 2); `AgentToolsServer::start(_, Some(HookHandler))` (Task 3).
- Produces:
  - campo `TerminalHandle::hooks: Mutex<HookState>`;
  - `pub fn hooks_settings(port: u16, token: &str) -> serde_json::Value` in `suspend.rs`, cioè l'oggetto `{"hooks": {...}}` con gli eventi della spec §1 e il timeout scelto (5 s);
  - `settings_arg` restituisce l'oggetto da unire invece della stringa. Il `--settings` diventa **uno solo**: statusline, se attiva, più hook. Per Claude c'è sempre quando esiste il server factorai.

Regole:
- lo `HookHandler` di una sessione chiama `parse_hook` e, se dà `Some`, `handle.hooks.lock().apply(e)`. Si risolve per terminal id: il server parte prima che l'handle esista, quindi ci vuole un `OnceLock`/`Weak` impostato all'inserimento. Scelta del builder, purché un hook arrivato prima dell'inserimento venga scartato senza panico;
- `set_status` con `next == Working` chiama `hooks.on_working()`.

- [ ] **Step 1: test che falliscono** in `terminal.rs mod tests`, accanto a `claude_argv_carries_the_usage_statusline_when_a_sink_is_set` (:4919):
  - `claude_argv_carries_hooks_even_without_a_sink`: un solo `--settings`, il cui JSON ha `hooks.Stop[0].hooks[0].type == "http"` e un url che finisce in `/hooks`;
  - `claude_argv_merges_hooks_and_statusline_in_one_settings`;
  - `codex_argv_has_no_hooks`.
  - In `suspend.rs`: `hooks_settings_lists_every_observed_event`.
- [ ] **Step 2:** `cargo test -p qursor-core claude_argv` → FAIL.
- [ ] **Step 3:** implementare.
- [ ] **Step 4:** `cargo test -p qursor-core` → PASS (tutta la suite: l'argv è condiviso).
- [ ] **Step 5:** commit `feat(core): every Claude session reports its hooks to the core`.

### Task 5: La sospensione nel core

**Files:**
- Modify: `crates/qursor-core/src/services/terminal.rs`:
  - `TerminalHandle`;
  - `TerminalExitEvent` :344;
  - `spawn_waiter` :2990;
  - `spawn_with_argv` :1911;
  - nuovo metodo vicino a `live_count` :1182.
- Modify: `crates/qursor-core/src/attention.rs` (`pub fn is_focused(&self) -> bool`)
- Modify: `crates/qursor-core/src/models/mod.rs` (`SettingKey::SessionSuspendMinutes` → `"sessions.suspend_minutes"`, :934/:983)
- Modify: `packages/types/src/index.ts` (`SettingKey`: `'sessionSuspendMinutes'`; `TerminalExitEvent.suspended: boolean`; `SuspendedSession`)
- Modify: `crates/qursor-core/src/server/mod.rs` (RPC `terminal.suspended`; timer accanto a `watch_parent` :153)

**Interfaces:**
- Consumes: `should_suspend`, `Candidate` (Task 2); `TerminalHandle::hooks` (Task 4).
- Produces:
  - `TerminalExitEvent { id, code, killed, suspended: bool }` (camelCase);
  - `#[derive(Serialize)] pub struct SuspendedSession { session_id: String, agent: String, at_ms: i64 }`;
  - `TerminalManager::suspend_idle(&self, now_ms: i64, minutes: i64, window_focused: bool) -> usize`: restituisce quante sessioni ha sospeso;
  - `TerminalManager::suspended(&self) -> Vec<SuspendedSession>`;
  - RPC `terminal.suspended` → `Vec<SuspendedSession>`.

Regole:
- `Candidate.on_screen = window_focused && ui.is_visible(id)`;
- `in_delegation = delegations.is_child(id) || !delegations.children_of(id).is_empty()`;
- `idle_ms = now_ms - last_activity`;
- sospendere = mettere `suspended: AtomicBool` sull'handle, poi `signal()`;
- `spawn_waiter` mette `suspended` nell'evento di uscita e, se è vero, inserisce la sessione in `suspended_sessions: Arc<DashMap<String, SuspendedSession>>`;
- `spawn_with_argv` toglie la sessione da quell'insieme;
- il timer gira ogni 30 s solo con `#[cfg(windows)]` e legge i minuti con `routines::numeric_setting(conn, SettingKey::SessionSuspendMinutes, 15)`;
- `live_count` e `working_count` non cambiano: il terminale sospeso esce dalla mappa come oggi, quindi non conta nel dialogo di chiusura.

- [ ] **Step 1: test che falliscono** in `mod windows_tests` (:5357), con il `sleeper` dei test #11 e uno stato hook impostato a mano sull'handle:
  - `an_idle_finished_session_is_suspended_with_reason_suspended`: `TerminalExitEvent.suspended == true` e la sessione compare in `suspended()`;
  - `a_session_with_an_open_request_is_not_suspended`;
  - `a_visible_session_in_a_focused_window_is_not_suspended`;
  - `suspended_session_is_listed_until_respawned`;
  - `suspending_from_waiting_input_does_not_want_you`: con un `AttentionNotifier` e un sink finto, nessuna notifica (`wants_you(WaitingInput, Stopped) == false`, `attention.rs:40`).
- [ ] **Step 2:** `cargo test -p qursor-core windows_tests` → FAIL.
- [ ] **Step 3:** implementare.
- [ ] **Step 4:** `cargo test -p qursor-core` e `cargo clippy -p qursor-core --all-targets -- -D warnings` → PASS.
- [ ] **Step 5:** commit `feat(core): idle finished Claude sessions are suspended`.

### Task 6: Il renderer sa che una tab è sospesa

**Files:**
- Modify: `apps/desktop/src/store/terminalStore.ts` (accanto a `removeByTerminal` :188)
- Modify: `apps/desktop/src/routes/__root.tsx` (adozione ~89-114, `onTerminalExit` ~248)
- Modify: `apps/desktop/src/components/terminal/Terminal.tsx` (`attachStream` `onTerminalExit` :905-911)
- Modify: `apps/desktop/src/lib/tauri.ts` (`terminalSuspended` accanto a `terminalList` :546)
- Modify: `apps/desktop/src/lib/core/mock.ts` (`terminal.suspended` → `[]`)
- Modify: `apps/desktop/src/components/layout/StatusDot.tsx`, `DESIGN.md` § Status Dot (:781)

**Interfaces:**
- Consumes: `TerminalExitEvent.suspended`, RPC `terminal.suspended` (Task 5).
- Produces:
  - store: `suspended: Record<string, true>` (non persistito);
  - `markSuspended(sessionId)` / `clearSuspended(sessionId)`;
  - stato del dot `'suspended'` con la sua etichetta "Sospesa", nel linguaggio di DESIGN.md (scelta del builder).

Regole:
- uscita con `suspended` → `removeByTerminal` come oggi, più `markSuspended`;
- in `attachStream` niente riga `[process exited: …]` quando `suspended`;
- all'adozione dopo un ricaricamento, `terminalSuspended()` → `markSuspended` per ognuna.

- [ ] **Step 1: test che falliscono** in `terminalStore.test.ts`: `markSuspended` e `clearSuspended`; un'uscita sospesa lascia la tab e la marca.
- [ ] **Step 2:** `pnpm --filter @factorai/desktop test terminalStore` → FAIL.
- [ ] **Step 3:** implementare.
- [ ] **Step 4:** `pnpm --filter @factorai/desktop test` e `pnpm typecheck` → PASS.
- [ ] **Step 5:** commit `feat(desktop): a suspended tab is marked, not shown as exited`.

### Task 7: Ripresa al focus, con la vecchia schermata e i tasti tenuti

**Files:**
- Modify: `apps/desktop/src/components/terminal/Terminal.tsx`:
  - `pool` :325;
  - `onData` :785;
  - `ensureTerminal` :1098;
  - effetto di montaggio del componente `Terminal`.
- Test: `apps/desktop/src/components/terminal/resume.test.ts` (nuovo), smoke in `tests/smoke/`

**Interfaces:**
- Consumes: `suspended`, `clearSuspended` (Task 6); la finestra a fuoco già nota al renderer (`attention.setWindowFocused`, `__root.tsx:278`).
- Produces: `export function resumeSuspended(sessionId: string, projectId: string, projectCwd: string | null): Promise<string>`.

Regole:
- si chiama quando la tab sospesa è quella mostrata **e** la finestra è a fuoco. Lo spawn passa per `ensureTerminal`, quindi `spawnInFlight` e il dedupe del core (#11) impediscono doppioni;
- la vecchia `PooledTerm` passa sotto la chiave `resuming:<sessionId>` e resta visibile. La nuova si crea nascosta e prende il suo posto (`showOnly`) al primo byte di output; solo allora la vecchia viene eliminata;
- i tasti premuti sulla vecchia finiscono in una coda per sessione. La coda si consegna una volta, nell'ordine, alla nuova al primo `status === 'WaitingInput'` dopo lo spawn: il titolo `✳` è già un segnale del renderer, `SessionStart` non arriva al renderer;
- il dot mostra "riprende…" finché la coda non viene consegnata;
- se lo spawn fallisce: `clearSuspended`, la vecchia schermata con l'errore scritto dentro, la tab torna "processo terminato" (F16). Nessun nuovo tentativo automatico.

- [ ] **Step 1: test che falliscono** (`resume.test.ts`, con `cmd.terminalSpawn` finto):
  - `focus_on_a_suspended_tab_spawns_once`: due chiamate ravvicinate → uno spawn;
  - `keys_typed_while_resuming_are_delivered_once`: `"ab"` poi `"c"` prima di `WaitingInput` → una sola scrittura `"abc"` dopo;
  - `the_old_screen_stays_until_first_output`;
  - `a_failed_resume_clears_suspended_and_does_not_retry`.
- [ ] **Step 2:** `pnpm --filter @factorai/desktop test resume` → FAIL.
- [ ] **Step 3:** implementare.
- [ ] **Step 4:** test unitari → PASS. Poi uno smoke in `tests/smoke/`, con il mock che emette `terminal:exit` con `suspended: true`: tab marcata, poi focus → spawn una volta, la tab torna viva. `pnpm e2e` → PASS.
- [ ] **Step 5:** commit `feat(desktop): a suspended session resumes when its tab is in front`.

### Task 8: Impostazione in Impostazioni

**Files:**
- Modify: `apps/desktop/src/lib/settingsDraft.ts` (`SECTION_FOR` :156, `numericSetting` come `CATCHUP` :245)
- Modify: `apps/desktop/src/components/settings/SettingsModal.tsx` (sezione `sessions` :815, sul modello della riga numerica delle routine :708-748)

**Interfaces:** `sessionSuspendMinutes` → sezione `sessions`, `numericSetting(text, 0, 1440)`.

Testo della riga: "Sospendi le sessioni ferme dopo (minuti)", con la descrizione "Una sessione che ha finito viene chiusa e riparte quando torni sulla sua tab. Quelle che aspettano una tua risposta restano accese. 0 = mai."

- [ ] **Step 1: test che fallisce** in `settingsDraft.test.ts`: `"0"` → `0`, `"15"` → `15`, `"-1"` e `"abc"` rifiutati come le altre righe numeriche.
- [ ] **Step 2:** `pnpm --filter @factorai/desktop test settingsDraft` → FAIL.
- [ ] **Step 3:** implementare.
- [ ] **Step 4:** test → PASS.
- [ ] **Step 5:** commit `feat(desktop): sessionSuspendMinutes in Settings`.

### Task 9: Documenti, gate completo, prova nella finestra vera

**Files:**
- Create: `specs/adr/0128-idle-sessions-are-suspended.md` (regola, segnali via hook, mai decidere al posto del proprietario)
- Modify: `specs/05-features.md` (vicino a F16 e al quit guard), `specs/03-backend-rust.md` (route `/hooks`, `TerminalExitEvent.suspended`, `terminal.suspended`)
- Modify: `docs/superpowers/specs/2026-11-26-local-core-design.md` (le tre righe del §7 della spec)
- Modify: `issues.md` (#10 chiusa)

- [ ] **Step 1:** scrivere i documenti.
- [ ] **Step 2:** gate completo (skill `quality-gate`): `pnpm format`, `lint`, `typecheck`, `test`, `e2e`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test` → tutto verde.
- [ ] **Step 3:** prova manuale (skill `manual-qa`) con `sessionSuspendMinutes = 1`:
  - una sessione che finisce, tab nascosta → sospesa dopo ~1–1,5 min;
  - clic sulla tab → pronta in ~2 s, la vecchia schermata visibile fino ad allora;
  - un tasto premuto durante la ripresa arriva;
  - una sessione con un permesso aperto, lasciata 3 min → mai sospesa;
  - nessuna notifica di attenzione.
- [ ] **Step 4:** commit `docs: session suspend, ADR-0128 and specs; closes #10`.
