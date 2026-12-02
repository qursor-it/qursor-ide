# Sospensione delle sessioni inattive — design

Data: 2026-12-01. Stato: approccio scelto dal proprietario (B + HTTP); design in
revisione. Chiude la issue #10 di `issues.md`. Viene **prima** del piano 2 del core
(sopravvivenza, `2026-11-26-local-core-design.md`), che poi la usa ad app chiusa.

## Intento

Ogni tab di sessione agente aperta è un processo `claude` vivo, con il suo server MCP
factorai e i server MCP dell'utente (`uvx`, ecc.). Non esiste un timeout: un'app
lasciata aperta per settimane con molte tab tiene tutto acceso. Un collega ha
osservato 21 `claude.exe` vivi, 18 fermi da 2 a 19 giorni, ~4,5 GB di RAM.

Una sessione che **ha finito** il suo lavoro ed è ferma da un po' viene **sospesa**:
il core chiude il processo (con tutto il suo albero), la tab resta. Quando il
proprietario torna su quella tab, la sessione **riparte da sola** con `--resume` e in
un paio di secondi è pronta.

### Perché

Liberare RAM (~200–250 MB per sessione ferma) senza che il proprietario debba gestire
niente e senza perdere nulla. Il proprietario: "una volta che si sono fermate e hanno
finito possono essere sospese", "riprenderla deve essere semplice e immediato, magari
quando il focus torna su quella tab", e le sessioni che aspettano una sua risposta
"le terrei accese, se riusciamo a capire bene quando è il caso".

### Misure che fondano il design (2026-11-30, issue #10)

`qursor-core` di release, ConPTY + MCP factorai + MCP utente, Claude Code 2.1.332,
Windows 11, 3 run per caso:

| Caso | Primo byte | Casella di input pronta |
|---|---|---|
| Sessione nuova | ~210 ms | ~1,5 s |
| `--resume`, transcript 486 KB | ~235 ms | ~1,7 s |
| `--resume`, transcript 6 MB | ~255 ms | ~2,2 s (schermo fermo a ~2,8 s) |

- Riprendere costa quasi come avviare: ~1,5 s fissi della CLI, il transcript aggiunge
  0,2–0,7 s.
- **Token: nessun costo in più.** La cache dei prompt vive minuti; dopo 15 minuti di
  inattività il messaggio successivo rilegge il contesto comunque. `--resume` non fa
  chiamate finché non si scrive. (Lo conferma l'hook `SessionStart` alla ripresa:
  `prompt_cache_likely_expired`.)
- La CLI aggiunge da sé ~300 byte di metadati al transcript a ogni ripresa/uscita
  (`tools-used`, `derived-from`, `session-owner`): trascurabile.

## Obiettivi

1. **Sospensione automatica** di una sessione agente Claude che ha finito il turno,
   non ha richieste aperte né comandi in background, ed è ferma da N minuti
   (default 15, configurabile, disattivabile).
2. **Mai interrompere una richiesta aperta**: permesso per uno strumento, domanda con
   opzioni (`AskUserQuestion`), richiesta di un server MCP (elicitation). Quelle
   sessioni restano accese finché il proprietario non risponde.
3. **Ripresa al focus**: quando la tab di una sessione sospesa diventa quella in
   primo piano, la sessione riparte subito con `--resume <id>`, senza clic.
4. **Ripresa che non si nota**: la tab mostra lo stato ("sospesa", poi
   "riprende…"); quello che si digita durante la ripresa non va perso.
5. **La regola vive nel core**, così con il piano 2 vale anche ad app chiusa senza
   rifarla.

## Non-obiettivi

- macOS e Linux: niente sospensione finché non è risolta la #12 (lì il kill uccide
  solo il processo principale, e sospendere ogni 15 minuti lascerebbe orfani i server
  MCP a ripetizione). **Mia scelta.**
- Codex e OpenCode: niente sospensione finché non hanno segnali affidabili come gli
  hook di Claude. Lo stato `Unknown` non si sospende mai.
- Shell del footer e tab SSH: non hanno `--resume`; perderebbero cartella,
  cronologia e processi. Mai sospese.
- Tab ripristinate dopo un riavvio dell'app: restano come oggi (grigie, ripartono al
  clic, F16). Estenderle alla ripresa al focus è una scelta separata.
- Sopravvivenza ad app chiusa, tray, dialogo di chiusura: piano 2.
- Pre-riscaldamento al passaggio del mouse: le misure non lo richiedono.

## Anti-obiettivi (fallimento anche se "funziona")

- **Una richiesta di permesso o una domanda interrotta dalla sospensione.** Nel
  dubbio la sessione resta accesa: l'errore ammesso è "consuma RAM", mai "ho perso la
  tua richiesta".
- **Un dev server o un comando lanciato dall'agente ucciso alle spalle.** Coperto da
  ciò che Claude dichiara (`background_tasks`, `session_crons`). Un processo lanciato
  staccato fuori dal meccanismo di Claude (`start …`, `nohup … &`) non è visto e
  muore con la sospensione: rischio accettato dal proprietario. Nessun controllo
  sull'albero dei processi; si aggiunge solo se un caso reale lo chiede.
- **I nostri hook che decidono al posto del proprietario.** Gli hook servono solo a
  *osservare*: non rispondono mai `allow`/`deny`, non bloccano, non cambiano input.
- **Toccare gli hook o le impostazioni dell'utente.**
- Una notifica "la sessione ti vuole" scatenata dalla sospensione.
- Una sessione sospesa sotto gli occhi del proprietario (tab visibile in finestra a
  fuoco).

## Vincoli

- Windows 11 è la piattaforma principale; macOS/Linux non vanno rotti (#12 resta a
  parte).
- Regole del proprietario: niente catch che inghiotte, niente default che nasconde
  un errore, niente workaround; nessun segreto nei log o in argv.
- Il kill della sessione usa il percorso che esiste già (Job Object / `taskkill /T`,
  `terminal.rs` `kill_process_tree`), così muore tutto l'albero.
- Le impostazioni che Rust legge vanno nella tabella SQLite `settings` (ADR-0013).
- Il server MCP factorai per sessione è scritto a mano, "una route, un metodo"
  (`agent_tools/server.rs`, ADR-0029): aggiungere una route va fatto con la stessa
  cura (autenticazione, limiti di dimensione).

## Approcci considerati

**Ordine.** (A) un unico piano sopravvivenza + sospensione: tutto progettato insieme,
ma piano grande e primo risultato tardi. **(B, scelto)** prima la sospensione, poi il
piano 2: piccola e autonoma, funziona già con il ciclo di vita di oggi, risolve subito
la RAM; il piano 2 la trova pronta nel core. (C) prima la sopravvivenza: per tutto il
piano 2 le sessioni ferme continuano a consumare, e di più ad app chiusa.

**Segnali.** Oggi lo stato viene dal titolo OSC (`osc_title.rs`): spinner = lavora,
`✳` = tocca a te. "Ha finito" e "aspetta un permesso" hanno lo stesso `✳`: serve un
segnale nuovo. **(HTTP, scelto)** gli hook di Claude Code di tipo `http` chiamano il
server MCP factorai che ogni sessione ha già (porta e token propri): niente file,
niente processi d'appoggio, istantaneo e già legato alla sessione. (File) un helper
scrive su file come la statusline e il core legge: ritardo, file da pulire, un
processo in più per evento. (Transcript) leggere dal `.jsonl` se l'ultimo strumento è
senza risultato: niente hook, ma in ritardo e dipendente dal formato.

## Design

### 1. Gli hook che passiamo a Claude

Ogni sessione Claude riceve, nel `--settings` che le passiamo già (oggi solo per la
statusline, `terminal.rs` ~1857-1883; da ora **sempre**, con la statusline dentro
quando è attiva), un blocco `hooks` di tipo `http` verso
`http://127.0.0.1:<porta della sessione>/hooks`, con lo stesso token della route MCP
come header `Authorization: Bearer`.

Eventi osservati (dalla documentazione ufficiale, `code.claude.com/docs/en/hooks.md`):

| Evento (matcher) | Significato per noi |
|---|---|
| `Stop` | turno finito. Porta `background_tasks` (comandi in background ancora vivi) |
| `UserPromptSubmit` | il proprietario ha scritto: si riparte |
| `PermissionRequest` | si apre una richiesta di permesso |
| `PreToolUse` (`AskUserQuestion`) | si apre una domanda con opzioni |
| `PostToolUse` (`AskUserQuestion`) | la domanda ha avuto risposta |
| `Elicitation` / `ElicitationResult` | si apre / si chiude una richiesta di un server MCP |
| `Notification` (`permission_prompt`, `elicitation_dialog`) | conferma, arriva dopo ~6 s: rinforzo, non fonte primaria |

La risposta della route è **sempre vuota e immediata** (200, nessun JSON di
decisione): per `PermissionRequest` e `PreToolUse` questo lascia a Claude il suo
comportamento normale (il dialogo compare). Timeout dell'hook breve (scelta del
builder, ~5 s). Il payload non finisce nei log (può contenere input di strumenti).

### 2. Lo stato che il core tiene per sessione

Accanto allo stato dal titolo, per ogni terminale agente Claude:

- `turn_finished: bool`: vero dopo `Stop`, falso dopo `UserPromptSubmit` o quando il
  titolo torna "lavora".
- `open_requests`: una richiesta aperta. Si apre con `PermissionRequest`,
  `PreToolUse(AskUserQuestion)`, `Elicitation` (o le `Notification`
  corrispondenti). Si chiude con `PostToolUse(AskUserQuestion)`,
  `ElicitationResult`, `Stop`, `UserPromptSubmit`, o il titolo che torna "lavora"
  (la fine di un permesso non ha un evento proprio: lo strumento che parte la mostra).
- `background_tasks` e `session_crons`: dall'ultimo `Stop` (comandi in background,
  sub-agenti, monitor, workflow, task MCP; e lavori pianificati come `/loop`).
- `last_activity`: istante dell'ultimo input (tasti dal client) o output del PTY.
- `hooks_seen: bool`: almeno un evento hook ricevuto.

### 3. La regola di sospensione (nel core)

Un timer del core (ogni ~30 s) sospende una sessione quando **tutte** valgono:

1. agente Claude, terminale vivo, stato dal titolo `WaitingInput`;
2. `hooks_seen` e `turn_finished` (senza hook, mai: Claude vecchio, hook disattivati
   da policy o da `disableAllHooks`, avvio non ancora completato);
3. nessuna richiesta aperta;
4. `background_tasks` e `session_crons` vuoti (**mia scelta** per i cron: un lavoro
   pianificato è lavoro in corso);
5. `now - last_activity ≥ N minuti` (impostazione, §6; 0 = spento);
6. non è la tab mostrata in una finestra, a fuoco o no (visibilità per terminale
   inviata dal client). Corretto il 2026-12-02: con la finestra a fuoco come
   condizione, una tab che il proprietario guardava accanto a un'altra finestra
   veniva sospesa;
7. non è un genitore con deleghe vive (ADR-0125/0126) né una delega;
8. nessuno spawn o kill in corso su quella sessione.

Sospendere = il kill che esiste già (albero dei processi), marcato come
**sospensione**: l'evento di uscita verso i client porta il motivo `suspended`. Lo
stato `Working → Stopped` non avviene (si sospende da `WaitingInput`), quindi
l'attenzione (F32, `wants_you`) non scatta; il builder lo verifica con un test.

**Il core ricorda le sessioni sospese** (**mia scelta**). Oggi un terminale uscito
viene dimenticato (`spawn_waiter` lo toglie dalla mappa, `terminal.rs` ~2992), quindi
il core non saprebbe più che quella sessione era sospesa: un ricaricamento del
renderer, un secondo client o il piano 2 (nessuno connesso al momento della
sospensione) non distinguerebbero una tab sospesa da una morta. Il core tiene un
insieme in memoria delle sessioni sospese (id sessione, agente, istante), che
`terminal.list` (o una chiamata accanto) restituisce, e lo svuota quando la sessione
riparte o la tab viene chiusa. Non si salva su disco: se il core esce, le tab tornano
come oggi dopo un riavvio (grigie, F16). Il piano 2 può aggiungere la persistenza se
serve.

### 4. La tab di una sessione sospesa

- Resta nella barra, con un badge "sospesa" distinto da "processo terminato"
  (DESIGN.md § Status Dot va esteso; aspetto del builder, nel linguaggio visivo
  esistente).
- L'ultima schermata resta visibile finché la sessione non riparte e disegna la sua.
  Il percorso di oggi (`restartSession`) butta via l'xterm subito (`disposeTerminal`,
  `Terminal.tsx` ~1027) e i tasti senza PTY vengono scartati (`onData`, ~785): serve un
  percorso nuovo. **Mia scelta:** la CLI ripresa disegna in un xterm nuovo, che
  prende il posto del vecchio al suo primo output; fino ad allora resta visibile il
  vecchio. Così niente storia duplicata (Claude con `--resume` ristampa da sé la
  conversazione) e niente schermo vuoto.
- Non conta come sessione viva per il dialogo di chiusura né per i contatori.

### 5. La ripresa al focus

- Quando la tab di una sessione sospesa diventa quella mostrata **e** la finestra è a
  fuoco, il renderer avvia la ripresa: lo stesso spawn del ripristino di oggi
  (`terminal.spawn` con il `sessionId`; `session_flag` sceglie `--resume`), senza
  clic. Il badge passa a "riprende…".
- I tasti digitati durante la ripresa vengono tenuti e consegnati quando la CLI è
  pronta (titolo `✳`/`WaitingInput` dopo l'avvio, o `SessionStart`). Il builder
  sceglie il segnale più affidabile dei due.
- Se la ripresa fallisce, la tab torna allo stato "processo terminato" di oggi con
  l'errore visibile; niente tentativi automatici a ripetizione.
- Il core rifiuta uno spawn doppio della stessa sessione (issue #11, fatta il
  2026-12-01, `b383514`): se la stessa sessione è già viva, chi chiede lo spawn
  riceve quel terminale. La ripresa al focus non può creare doppioni.
- **Una routine che scatta su una sessione sospesa** (**mia scelta**): la riprende
  come oggi riprende una sessione non viva. La sessione esce dall'insieme delle
  sospese e la tab torna viva dal percorso di adozione che esiste già (`terminal.list`).

### 6. Impostazione

`sessionSuspendMinutes` nella tabella `settings` (Rust la legge): intero, default 15,
`0` = mai. Una riga in Impostazioni nella sezione delle sessioni/agenti, con testo
che dice cosa fa e che le sessioni che aspettano una risposta non vengono sospese.

### 7. Con il piano 2

Nulla da rifare: la regola è nel core. Il piano 2 aggiunge che ad app chiusa la
condizione 6 è sempre falsa (nessuna finestra), la tray mostra "N attive · M sospese",
e il core si spegne quando non ha né client né processi vivi (tutto sospeso). Al
rientro le tab sospese ripartono al focus come qui. Il design del piano 2 va
aggiornato con queste tre righe.

## Prima di tutto: una prova (primo task del piano)

La documentazione non chiarisce tre cose; si verificano su Claude Code 2.1.332 con un
progetto usa-e-getta, registrando i payload:

1. un hook `http` passato via `--settings` (JSON inline) con l'header `Authorization`
   viene chiamato. La documentazione mostra `headers` riempiti da variabili
   d'ambiente elencate in `allowedEnvVars`; se un valore letterale non funziona, il
   token va nell'ambiente del figlio (mai in argv);
2. i nostri hook **si sommano** a quelli dell'utente (`~/.claude/settings.json` e di
   progetto) senza sostituirli;
3. i nomi esatti dei campi (`background_tasks` in `Stop`, `tool_name` in
   `PreToolUse`), e che una risposta vuota a `PermissionRequest` lascia comparire il
   dialogo normale.

Se 1 o 2 falliscono, ci si ferma e si torna dal proprietario (il fallback "file" è
più costoso e va riscelto).

### Esiti (2026-12-01, Claude Code 2.1.333, Windows 11)

Prova fatta con `claude -p` e con una sessione interattiva in un PTY, hook `http`
verso un server di registrazione locale.

1. **Header letterale: funziona.** `"headers": {"Authorization": "Bearer …"}` in
   `--settings` inline arriva così com'è; niente `allowedEnvVars`. È la stessa strada
   del token di `/mcp` in `--mcp-config` (`agent_tools/server.rs:114`).
2. **Somma: funziona.** Un hook `Stop` nel `.claude/settings.json` del progetto e il
   nostro scattano entrambi; senza il nostro `--settings` scatta solo il suo.
3. Campi e comportamento:
   - ogni corpo ha `hook_event_name`, `session_id`, `transcript_path`, `cwd`;
   - `Stop`: `background_tasks` è un array di oggetti
     (`{id, type: "shell", status: "running", description, command}`), vuoto quando
     nulla gira; `session_crons` è un array. I task finiti spariscono dall'array;
   - `PermissionRequest`: porta `tool_name` (`"Bash"`). Con risposta vuota il
     dialogo normale compare (verificato sullo schermo);
   - `Notification`: il tipo è nel campo `notification_type`
     (`"permission_prompt"`), arriva dopo il `PermissionRequest`;
   - `AskUserQuestion` produce in ordine `PreToolUse` (`tool_name:
     "AskUserQuestion"`), **anche** `PermissionRequest` con lo stesso `tool_name`, poi,
     dopo la risposta, `PostToolUse` e `Stop`;
   - `Stop` può arrivare due volte di fila per lo stesso turno: la macchina degli
     stati deve essere idempotente (lo è: `Stop` imposta, non conta);
   - un messaggio di ritorno di un task in background (task-notification) produce
     un `UserPromptSubmit` senza che il proprietario scriva: riapre il turno, corretto;
   - **un permesso rifiutato con Esc non produce nessun evento** (né `Stop` né altro):
     la richiesta resta "aperta" finché il proprietario non scrive o il titolo torna
     "lavora". Errore nella direzione ammessa (la sessione resta accesa), accettato;
   - `Elicitation`/`ElicitationResult` non provati (serve un server MCP che li
     chieda): nomi dalla documentazione;
   - una cartella nuova mostra prima il dialogo "Do you trust this folder?"; non
     produce hook.

## Test

- Unitari, nel core: la regola del §3 come funzione pura su uno stato (tutti i casi
  delle 8 condizioni); la macchina degli eventi del §2 (apertura/chiusura delle
  richieste, `Stop` con e senza `background_tasks`).
- Integrazione (`crates/qursor-core/tests`): la route `/hooks` autentica, rifiuta
  token sbagliati e corpi troppo grandi, e risponde vuoto; un terminale finto che
  riceve `Stop` e resta fermo viene sospeso con motivo `suspended`, uno con una
  richiesta aperta no.
- Renderer: la ripresa al focus (tab sospesa mostrata → spawn una volta sola), i
  tasti tenuti e consegnati; smoke con il mock core.
- Manuale nella finestra vera: sessione che finisce → sospesa dopo il tempo (in prova
  1 minuto) → clic sulla tab → pronta in ~2 s; sessione con un permesso aperto →
  mai sospesa.

## Cosa produce il lavoro oltre al codice

- ADR nuovo: "Le sessioni inattive si sospendono" (regola, segnali via hook, mai
  decidere al posto del proprietario).
- `specs/05-features.md`: la sospensione e la ripresa al focus vicino a F16 e al
  quit guard; `specs/03-backend-rust.md`: la route `/hooks` e l'evento di uscita con
  motivo.
- `issues.md`: chiusura della #10.

## Lasciato al builder

Intervallo del timer; timeout degli hook; aspetto del badge (nel linguaggio di
DESIGN.md); segnale di "CLI pronta" per consegnare i tasti; dove sta la riga
dell'impostazione; nomi dei campi e dei tipi.
