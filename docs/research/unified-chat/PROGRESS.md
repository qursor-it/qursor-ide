# Diario di progetto · Unified Chat e Antigravity

Branch `feat/agent-map` · 16 dicembre 2026

## Obiettivi e vincoli

Unificare il dialogo tra agenti locali, conservare il terminale originale e le modalità di accesso ufficiali. Nessun passaggio automatico a un servizio a consumo. Trasferire il contesto tra fornitori solo su consenso. Nessuna credenziale nella chat o nel registro.

## Attività

- Avvio · Verificato il ramo di lavoro e aggiornati i riferimenti Git. Tre agenti Astra 6.3, due High per protocolli e quote, uno Medium per l'interfaccia. Coordinamento, integrazione e verifica nel processo principale.
- Ricognizione · Sul computer sono presenti Codex 0.178.0, OpenCode 1.18.31 e Claude Code. Antigravity CLI non risulta nel PATH. Il launcher esistente apre sessioni terminale e F53 gestisce già il passaggio fra agenti.
- Progettazione · Definito il contratto della vista. Primo percorso previsto da New chat per un progetto locale. Cronologia distinta per progetto, trasferimento esplicito, arresto del turno e terminali invariati.

- Contratto · Aggiunti F54, ADR-0165 e comandi di scoperta, invio e arresto. Il primo rilascio usa sessioni brevi su stdio con cronologia locale e controlli di consenso. Claude Code resta nel terminale. Lo studio dei provider è in [providers.md](providers.md).

- Runtime · Creato il trasporto JSON-RPC con canale di streaming, arresto dell'albero dei processi, timeout e rifiuto delle richieste di autorizzazione. Codex ha confermato account ChatGPT, catalogo dei modelli, provider OpenAI e sandbox readOnly su un thread effimero senza prompt. OpenCode ACP verificato separatamente con configurazione di prova e senza inferenza.
- Interfaccia · Integrata la vista con New chat, cronologia locale, selettori dinamici, Stop e conferma di cancellazione. Prime verifiche della vista con dati simulati e screenshot. In corso i test del flusso completo.

- Prova integrata · Playwright ha verificato New chat, invio nello stesso contesto, isolamento e condivisione su richiesta, ripristino dopo il ricaricamento e cancellazione. Dati di prova, nessun invio a pagamento. Avviati controlli indipendenti su protocollo e processi. La scoperta del catalogo viene eseguita solo per l'agente selezionato.
- Antigravity · Inserito il lettore delle quote CLI 1.5.22+ con timeout e controlli dello schema. Orbit e il pannello dei dettagli usano il consumo più alto per ciascuna finestra. [Dettagli della sorgente](../antigravity-usage.md).

- Revisione indipendente · Corretti la correlazione degli eventi anticipati di Codex, gli aggiornamenti di altre sessioni ACP e la cancellazione durante l'avvio. Ogni risposta completa viene ricostruita dal backend. I tentativi interrotti o rifiutati restano bozze. La cronologia locale filtra i segreti riconoscibili, esclude gli strumenti e conserva fino a 100 messaggi e 512 KiB per progetto. Una seconda revisione ha aggiunto il controllo dei 64 KB in ingresso e un nuovo tentativo per la scoperta dei modelli.

- Primo commit · `e49642a1` comprende quote, documenti di ricerca, decisione architetturale e contratto condiviso. La [guida della preview](README.md) riassume requisiti, comportamento e limiti.
- QA · I due scenari Playwright della chat sono passati, compreso il recupero delle bozze dopo errore e Stop. Lanciata la suite generale del repository. Il primo passaggio ha registrato timeout anche in menu esterni alla nuova chat, da ricontrollare in isolamento.

- Secondo commit · `0e221f35` integra il dialogo, gli adattatori, i comandi e i test. La prova opzionale `installed_codex_catalog` ha letto il catalogo reale con il profilo ChatGPT locale, usando il percorso applicativo completo e una cartella di prova, senza inferenza. Superati 15 test Rust mirati, 8 test del componente e i due scenari browser della chat.
- Controlli estesi · Il caso Continue with è passato al nuovo tentativo separato. La suite Rust ha registrato un timeout nel conteggio di uscita dei terminali, passato in isolamento. Secondo passaggio con tre thread di test e due processi di compilazione. Nessuna modifica ai test esterni alla funzionalità.

- Playwright · Nel passaggio generale con tre worker, 593 test riusciti al primo tentativo, 6 al secondo e 1 timeout. Il controllo successivo in serie ha superato 22 test su 22, inclusi i sette casi instabili, le due prove della chat, il launcher, Orbit e la barra di stato. Screenshot locali della vista integrata con dati di prova in `unified-chat-populated.png` e `unified-chat-switch.png`.
- Verifiche statiche · Superati lint, typecheck, test JavaScript, formattazione frontend, controlli delle dipendenze, nomi, byte e Clippy. Rustfmt globale segnala ancora differenze già presenti in `services/gh/checkout.rs` e `services/jsonl.rs`.
- Verifica finale Rust · Il secondo passaggio completo di cargo test --workspace -j 2 con tre thread di test si è concluso con successo. Rimangono da verificare le quote su un account Antigravity reale e le risposte dei provider con richieste effettive.

## Seconda fase · Chat multimediale

- Analisi di Claude Code con la CLI locale e delle condizioni per le subscription. Lavoro in parallelo su protocollo, interfaccia e allegati.
- Prima della modifica, la chat mostra solo il testo alternativo delle immagini. Il terminale Claude ha già un percorso separato per gli appunti.

- Claude Code · Implementata la modalità stampa con JSON bidirezionale, login nativo e strumenti disabilitati. Verificato il controllo del piano sulla CLI locale 2.1.348 senza inviare prompt. Vedi ADR-0166.
- Allegati · Il composer accetta immagini dagli appunti, selezione di file e trascinamento desktop. I file restano nella bozza dopo un errore. Cronologia e cambio agente escludono gli allegati, anche quando si condivide il testo.
- Interfaccia · Aggiunti zoom, blocchi di codice con Monaco e copia, diff colorati, contesto e quote del piano. Le quote Claude rispettano il profilo assegnato al progetto.
- Verifiche mirate · 18 test Rust, 11 test frontend e 4 scenari Playwright superati. Screenshot locali con dati sintetici in unified-chat-attachments.png, unified-chat-claude.png e unified-chat-result.png. Avviati i controlli estesi.

- Appunti · Prova aggiuntiva in Chromium con un PNG negli appunti e pressione di Ctrl+V. Il testo nella bozza è rimasto intatto, la miniatura si è aperta e l’immagine è rimasta nel messaggio dopo l’invio simulato.
- Qualità · Superati controlli frontend, Clippy e test dei componenti aggiornati. I primi due timeout esterni alla chat sono passati al secondo tentativo. Copie delle schermate incluse nella [guida](README.md#schermate).

- Esito finale · Playwright completato con 599 test al primo tentativo e tre al secondo (file viewer, sessioni fissate e worktree). Il quarto scenario della chat, aggiunto durante il passaggio generale, è passato nella suite mirata. Superati tutti i controlli pnpm, Clippy e cargo test --workspace. Rustfmt globale rileva differenze precedenti in services/gh/checkout.rs e services/jsonl.rs, lasciate invariate.
- Limiti della verifica · Interfaccia provata con renderer Chromium e bridge simulato. Il trascinamento nativo Tauri e le risposte vere dei provider con allegati restano da verificare. Nessuna inferenza inviata.

## Studio delle deleghe tra provider

- Confrontati T3 Code, Zed, OpenCode, Pi, Vibe Kanban e OpenAI Agents SDK con F50 e F54. [Analisi e primo esperimento proposto](orchestration.md). Nessuna modifica applicativa.

## Workspace e deleghe

- Avvio del passaggio dal modal a conversazioni con id autonomi, schede di progetto e attività figlie. In parallelo persistenza SQLite, permessi e strumenti dei provider.

## 16 dicembre 2026 — Integrazione nel progetto

- Portata la chat nelle schede, nella ricerca e nel progetto. Aggiunte persistenza SQLite e importazione della preview.
- Introdotte deleghe manuali tra provider, scelta del worktree, limiti di concorrenza e bozze per gli scambi di contesto.
- Aggiunte autorizzazioni per singola richiesta, modalità Ask ed Edit e bozze per azioni Git e review.
- Aggiornati guida e screenshot con dati sintetici. Nessun prompt inviato agli account reali durante questi test.

### Verifica della chat integrata

- Playwright ha superato 604 casi su 607 in parallelo. I tre timeout (app rail, Canvas e video) sono passati in sequenza. Verificato anche il caso aggiuntivo di ripristino del worktree di una delega Claude Code.
- Superati test unitari, controlli TypeScript, lint, dipendenze, nomi, formattazione frontend e Clippy. Per la chat Rust sono passati 29 test e due test con account reale sono rimasti esclusi.
- Il controllo globale rustfmt segnala differenze preesistenti in checkout.rs e jsonl.rs.
- L’intera suite Rust è passata in sequenza dopo un errore intermittente nel riavvio di un terminale. Ricompilato locus-core, verificati entrambi i processi Windows e aperto il selettore di progetto nella finestra nativa.

## 16 dicembre 2026 — Cataloghi e modalità

- Sostituito il catalogo statico di Claude Code con la risposta di inizializzazione della CLI. Verificate 14 voci locali senza inviare prompt. Aggiunte paginazione e identificatori per Codex.
- Auto predefinito e Plan per chat e deleghe. Plan resta selezionato al cambio agente.
- Cataloghi condivisi tra chat dello stesso progetto e worktree, inclusi i provider non disponibili. Aggiunto aggiornamento manuale in Settings → Agents. Test browser sul numero di richieste e sulla scelta di una versione precedente.
- Passati 58 test browser mirati, test unitari frontend, lint, typecheck, Clippy, 30 test Rust della chat e due controlli locali su Codex e Claude Code. Verificato il comando di aggiornamento nella finestra Windows.

## 16 dicembre 2026 — Continuità del contesto e interfaccia terminale

- Analizzato T3 Code con tre agenti Astra 6.3 medium. Riferimenti al [trasferimento del contesto](https://github.com/pingdotgg/t3code/blob/5d7ee0a446db73bfa2f393a6c886d87b01debd68/apps/server/src/orchestration-v2/ContextHandoffService.ts#L600-L681), al [catalogo Claude](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/ClaudeModelCatalog.ts#L227-L245) e alle [righe delle attività](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/chat/TimelineWorkEntryRow.tsx).
- Aggiunta condivisione del testo recente nello stesso thread con esclusione manuale. Un messaggio molto lungo viene abbreviato per preservare parte dello storico. Nessun trasferimento automatico dei file o dello stato degli strumenti.
- Corretto il rifiuto di medium per Haiku. Verificato il testo inviato a Codex con BANANA, inclusi i limiti di contesto. Risposte simulate nel browser.
- Allineati prompt, messaggi, codice e attività in un flusso monospaziato.

## 16 dicembre 2026 — Attività temporanee e interruzione

- Per le prossime modifiche alla chat, confrontare prima i repository di T3 Code e Orca e annotare i riferimenti utili qui.
- Consultati [T3 Code, gruppi di attività e timer](https://github.com/pingdotgg/t3code/blob/c64bfec2e82f403d2f53247860929a6504e31d0b/apps/web/src/components/chat/TimelineWorkGroupRows.tsx) e [Orca, stato del turno e tentativi automatici](https://github.com/stablyai/orca/blob/6bd5ebf1cf4a86824cd727f60c333411260d30d0/src/renderer/src/components/native-chat/messages/reasoning/NativeChatTurnActivityLine.tsx).
- Aggiunta riga espandibile con fasi reali, tempo trascorso e avviso di inattività. Il conto alla rovescia riguarda lo stop locale. Nessun nuovo invio automatico.
- Esc, Ctrl+C e Stop ripristinano la bozza. Edit last message modifica solo il thread locale previa conferma.
- Verificati 33 test Rust della chat e 16 casi browser. Timeout e risposta tardiva di OpenCode simulati senza inviare prompt.

## Fase 1 — Coda, correzioni e recupero

- Confrontati [QueuedRunsControl di T3](https://github.com/pingdotgg/t3code/blob/c64bfec2e82f403d2f53247860929a6504e31d0b/apps/web/src/components/chat/QueuedRunsControl.tsx) e [recupero di Orca](https://github.com/stablyai/orca/blob/6bd5ebf1cf4a86824cd727f60c333411260d30d0/src/renderer/src/components/native-chat-recovery/failures/native-chat-resume-failure-guidance.ts).
- Coda di testo in memoria per thread attivo. Si sospende su errore, modifica in corso o cambio del destinatario. Retry esplicito, nessun invio automatico dopo un errore. Steer solo su Codex con conferma del turno nativo.
- 35 test Rust della chat e 17 casi Playwright superati. Nessun prompt a pagamento. [Schermata con dati simulati](queue.png).

## Fase 2 — Memoria nativa facoltativa

- Ripreso il criterio del delta di [T3 Code](https://github.com/pingdotgg/t3code/blob/c64bfec2e82f403d2f53247860929a6504e31d0b/apps/server/src/orchestration-v2/ContextHandoffService.ts) con un cursore per sessione e configurazione. Il cursore avanza solo alla conferma.
- Codex e Claude Code possono riprendere la sessione. ACP richiede supporto esplicito per session/resume e opzioni verificabili. Le cartelle temporanee, gli allegati e l’esclusione di cronologia mista non usano la ripresa.
- [Context and memory](memory.png) mostra il testo candidato prima del filtro. Verificata la ripresa dopo reload tramite bridge simulato. Nessun turno reale a pagamento.

## Fase 3 — Checkpoint, fork e ripristino

- Confrontati [isolamento in T3](https://github.com/pingdotgg/t3code/blob/c64bfec2e82f403d2f53247860929a6504e31d0b/apps/server/src/orchestration-v2/CheckpointRestoreSafety.ts) e [checkpoint di stato in Orca](https://github.com/stablyai/orca/blob/6bd5ebf1cf4a86824cd727f60c333411260d30d0/docs/site/content/docs/cli/worktree-checkpoints.mdx). Locus mantiene copie locali in memoria e non scrive nell’indice Git.
- [Review changes](review.png) con conferma, selezione per file e controlli su modifiche successive. Fork e rewind separati dalla gestione del filesystem.
- 44 test Rust della chat superati, verificati tramite Playwright ripristino con conferma, cronologie distinte e riapertura.

## Fase 4 — Gruppi di agenti e recupero

- Riferimenti per la supervisione dei subagenti in [T3 Code](https://github.com/pingdotgg/t3code/blob/c64bfec2e82f403d2f53247860929a6504e31d0b/apps/web/src/components/chat/ThreadSubagentsPanel.tsx) e [Orca](https://github.com/stablyai/orca/blob/6bd5ebf1cf4a86824cd727f60c333411260d30d0/src/renderer/src/components/native-chat/subagents/NativeChatSubagentRun.tsx).
- Aggiunti [revisione degli incarichi](team.png), avvio controllato, stato per agente e raccolta dei risultati in bozza. Aggiunti ricerca modelli, preferiti, menzioni di percorsi, cronologia e comandi rapidi.
- Il backend comunica l’accettazione del testo filtrato per recuperare un turno interrotto. Aggiunta una prova di riapertura senza reinvio.
- Il test degli incarichi in sequenza ha rilevato un doppio invio al rimontaggio in Strict Mode. L’avvio ora è annullabile durante lo smontaggio.
- 22 scenari Playwright con provider simulati e 44 test Rust della chat superati. Nessun prompt inviato agli account personali durante le prove.

## Fase 5 — Modelli dei subagenti

- Aggiunte [preferenze per provider](routing.png), override nelle menzioni e Smart routing facoltativo per /team. Riutilizzato il catalogo della chat.
- Controlli sui livelli supportati in revisione e prima dell’invio. Test con modello simulato, default low, massimo medium e proposta high.

## Fase 6 — Progetti e quote prima del primo messaggio

- [Menu Add](project-actions.png) con apertura cartella, importazione raggruppata e nuovo gruppo. Le fonti locali restano accessibili anche con CLI disinstallate.
- [Panoramica del progetto](project-overview.png) con un solo pulsante New chat. Nella conversazione resta disponibile quello globale.
- [Quote nel compositore](chat-plan-limits.png) dal profilo selezionato, con aggiornamento manuale. Screenshot da un progetto di prova con dati simulati. La lettura delle quote parte già all’avvio. Il contesto appare dopo il primo dato del provider. Per Claude, senza dati salvati o di stato, la lettura anticipata dall’endpoint Anthropic richiede l’attivazione esplicita in Settings → Usage.

## Fase 7 — Quote settimanali nella barra di Windows

- [Anteprima nativa con dati simulati](weekly-taskbar.png). Micro e Mini in spazi stretti mostrano le 5 ore sull’anello esterno e la settimana su quello interno. Classic conserva la percentuale settimanale o la barra se è stata selezionata solo quella.
- Settings → Usage → Taskbar widget usa Weekly percentage e Weekly bar anche nelle densità ridotte. Disattivare entrambe per nascondere l’indicatore settimanale.
- Verificati 58 test Rust del widget e sette scenari Playwright. La presenza di processi Claude non genera letture di quota. In assenza di dati della status line, l’endpoint Anthropic resta facoltativo e disattivato per impostazione predefinita.
