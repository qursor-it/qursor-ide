# qursor-core, piano 3: un aggiornamento sospende le sessioni invece di ucciderle — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** riavviare per aggiornare non uccide più le sessioni Claude. Le sospende, e dopo l'aggiornamento ogni tab riprende con `--resume` quando ci torni.

**Architecture:** una nuova RPC del core, `core.suspendAll`, segna come sospese tutte le sessioni Claude vive e le chiude con il percorso della sospensione per inattività. Questo le mette in `suspended.json`. La RPC aspetta che siano uscite, poi fa lo `shutdown` di oggi per tutto il resto.

Il riavvio dell'updater chiama `core.suspendAll` al posto di `core.shutdown`. La nuova versione trova `suspended.json` all'avvio, e il renderer tratta quelle tab come oggi tratta le sospese: riprendono al focus.

**Tech Stack:** Rust (qursor-core, app Tauri), React/TS.

**Spec:** `docs/superpowers/specs/2026-11-26-local-core-design.md` §6. Questo piano **sostituisce** la copia per versione e i due core in parallelo, che diventano un piano 3b in issue. Per le parti riusate: ADR-0128 (sospensione) e ADR-0130 (sessioni che sopravvivono all'app).

## Scelte (decise con il proprietario il 2026-12-03)

1. **Aggiornare = sospendere tutto.** Non c'è copia del core per versione e non ci sono due core: il core si chiude come oggi, ma le sessioni Claude ripartono con `--resume`.
2. **Si perde il lavoro in corso.** Il dialogo dice quante sessioni stanno lavorando e offre "Later" oppure "Update now".
3. **Codex, OpenCode, shell e SSH si chiudono come oggi.** Le tab agente di Codex e OpenCode tornano come tab ferme (F16) e ripartono al clic.
4. **Vale su tutte le piattaforme.** La ripresa al focus non dipende dal sistema. Il kill su macOS e Linux resta quello di oggi (issue #12).
5. **La copia per versione e i due core** vanno in una nuova issue: "piano 3b".

## Global Constraints

- RPC `core.suspendAll` (nessun parametro): non risponde prima che `suspended.json` contenga ogni sessione Claude che era viva.
- Attesa massima di `SUSPEND_ALL_WAIT = 5 s` per le uscite. Una sessione che non esce entro quel tempo viene comunque chiusa dallo `shutdown`, e la risposta ne riporta il numero (`notSuspended`).
- Sono sospese solo le sessioni `TerminalKind::Agent` con agente Claude, qualunque sia il loro stato: anche quelle che lavorano o hanno una richiesta aperta.
- La risposta è `{ suspended: number, notSuspended: number }`, e poi il core esce come con `core.shutdown {keepTerminals:false}`.
- Testi dell'interfaccia in inglese. Nessun catch che inghiotte e nessun default che nasconde un errore.

## Review Focus

1. **Una sessione che sta lavorando al momento del riavvio:** è sospesa lo stesso, e dopo l'aggiornamento riprende la conversazione. Il turno interrotto si perde, e il dialogo l'aveva detto. Test nel Task 1 (`suspend_all_takes_working_sessions_too`).
2. **Un processo che non esce entro 5 s:** il core si chiude comunque, e la risposta conta quella sessione in `notSuspended`. Test nel Task 1.
3. **La nuova versione parte con un `suspended.json` di quella vecchia:** le tab tornano "Suspended" e riprendono al focus. Test nel Task 1: un nuovo manager sullo stesso data dir vede le sessioni.
4. **Il core non risponde al riavvio:** l'errore si mostra e l'aggiornamento non si installa, come oggi con `coreShutdown`. Test nel Task 2.
5. **"Restore open tabs" spento:** la pulizia all'avvio (`retainSuspended`) dimentica le sospese, come già scritto nell'ADR-0130. Non cambia, si documenta e basta.

---

### Task 1: `core.suspendAll` nel core

**Files:**
- `crates/qursor-core/src/services/terminal.rs`: un nuovo metodo vicino a `suspend_idle` (~:1385), riusando il segno di sospensione e `signal()` (~:3477).
- `crates/qursor-core/src/server/mod.rs`: la RPC, vicino a `core.shutdown` (~:922).
- Test: `mod tests` in terminal.rs, e `crates/qursor-core/tests/core_ws.rs`.

**Interfaces:**
- Produces:
  - `TerminalManager::suspend_all(&self, wait: Duration) -> SuspendAll`, con `pub struct SuspendAll { pub suspended: usize, pub not_suspended: usize }`. Segna e chiude ogni terminale Agent/Claude, poi aspetta fino a `wait` che lascino la mappa (cioè che `spawn_waiter` li abbia scritti nel set persistito);
  - RPC `core.suspendAll` → `{ suspended, notSuspended }`, poi lo stesso `shutdown()` di `core.shutdown {keepTerminals:false}`.

- [ ] **Step 1: test che falliscono:**
  - `suspend_all_puts_every_claude_session_in_the_suspended_set`: due sessioni Claude `sleeper` (helper esistente) e una shell. Dopo `suspend_all`, `suspended()` contiene le due sessioni, e un nuovo manager sullo stesso data dir le rilegge;
  - `suspend_all_takes_working_sessions_too`: con lo stato `Working` e una richiesta aperta impostati a mano, la sessione viene sospesa comunque;
  - `a_session_that_does_not_exit_in_time_is_counted`: con `wait = 0` il risultato ha `not_suspended > 0`. Se non c'è un modo economico per tenerla viva, va bene anche `wait` a zero: la sessione esce dopo il controllo;
  - in core_ws: `core.suspendAll` risponde con i conteggi, il processo del core esce e `suspended.json` contiene le sessioni.
- [ ] **Step 2:** FAIL. **Step 3:** implementare, con `SUSPEND_ALL_WAIT = 5 s` usato dalla RPC. **Step 4:** test verdi e clippy pulito.
- [ ] **Step 5:** commit `feat(core): core.suspendAll suspends every Claude session before stopping`.

### Task 2: il riavvio dell'updater sospende

**Files:**
- `apps/desktop/src-tauri/src/core_link.rs`: `CoreLink::suspend_all`, accanto a `shutdown` ~:222.
- `apps/desktop/src-tauri/src/commands/core.rs`: comando `core_suspend_all`, accanto a `core_shutdown` ~:23. Va registrato in `lib.rs` ~:391.
- `apps/desktop/src/lib/tauri.ts`: `coreSuspendAll`, accanto a `coreShutdown` ~:637.
- `apps/desktop/src/hooks/useUpdater.ts`: `restart()` ~:164-187, e i suoi test.
- `apps/desktop/src/components/layout/RestartConfirm.tsx` e `lib/quitConfirm.ts`: il testo.
- Mock `apps/desktop/src/lib/core/mock.ts`, e lo smoke `tests/smoke/update-badge.spec.ts`.

**Interfaces:**
- Consumes: RPC `core.suspendAll` (Task 1).
- Produces: `cmd.coreSuspendAll(): Promise<{ suspended: number; notSuspended: number }>`.

Regole:
- **Ordine:** `restart()` chiama `coreSuspendAll()` al posto di `coreShutdown()`; il resto non cambia (su Windows `install()`, poi `relaunch()`). Se `coreSuspendAll` fallisce, l'errore si mostra come quello di `install` e il riavvio non prosegue.
- **Quando compare il dialogo:** con sessioni agente vive, come oggi.
- **Testo del dialogo:**
  - titolo: "Restart to update?";
  - corpo, senza sessioni che lavorano: "Qursor IDE {version} is ready. Claude sessions pause and resume when you return to their tab; shells and other agents stop.";
  - corpo, con N sessioni che lavorano: aggiungere "{N} session(s) are working and will be interrupted.";
  - bottoni: "Later" e "Update now".
- **Conteggio:** `working` viene dal conteggio che il renderer ha già (`bySession` con stato `working`).

- [ ] **Step 1: test che falliscono:**
  - in `useUpdater.test.ts` l'ordine diventa `['download','coreSuspendAll','install','relaunch']` su Windows;
  - un fallimento di `coreSuspendAll` → errore mostrato, niente `install` e niente `relaunch`;
  - in `quitConfirm.test.ts`, le frasi con 0 e con N sessioni che lavorano;
  - lo smoke dell'update badge è aggiornato al nuovo testo e al bottone "Update now".
- [ ] **Step 2:** FAIL. **Step 3:** implementare. **Step 4:** verdi: unit, `cargo test -p qursor-ide --lib`, typecheck, lint, format, `pnpm e2e tests/smoke/update-badge.spec.ts`.
- [ ] **Step 5:** commit `feat: restarting to update suspends Claude sessions instead of stopping them`.

### Task 3: documenti e prova

**Files:**
- `specs/adr/0130-sessions-can-outlive-the-app.md`: una sezione "Updates" con le scelte 1–4 e il rimando al piano 3b.
- `specs/05-features.md`: il paragrafo sul riavvio per aggiornare.
- `docs/superpowers/specs/2026-11-26-local-core-design.md` §6: una nota "Esiti del piano 3", che dice che la copia per versione e i due core sono rimandati al piano 3b.
- `issues.md`: aprire "#23 Plan 3b: update while sessions keep running", con la copia del core per versione, i due core in parallelo e l'adattatore del protocollo.

- [ ] **Step 1:** scrivere i documenti.
- [ ] **Step 2: prova a livello del core**, con uno script come nel piano 2 e Claude vero:
  - avviare il core del branch su una copia del database e aprire una sessione che risponde;
  - chiamare `core.suspendAll` e controllare che il core esca e che `suspended.json` contenga la sessione;
  - avviare un core nuovo sullo stesso data dir: `terminal.suspended` deve elencare la sessione, e uno spawn della stessa sessione deve riprendere la conversazione.
- [ ] **Step 3:** commit `docs: restarting to update suspends sessions (plan 3); issue #23 for plan 3b`.
