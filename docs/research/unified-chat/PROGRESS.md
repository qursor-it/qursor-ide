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
