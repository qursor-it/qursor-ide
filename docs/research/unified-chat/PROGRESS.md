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
