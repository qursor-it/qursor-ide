# 16 — Domande aperte

Scopo: le decisioni che questa revisione non può prendere da sola. Ognuna dice
chi decide e cosa la sblocca.

**Decise dal proprietario il 2026-12-04:** Q1 (strategia B, ADR-0131 accettato),
Q4 (un progetto appartiene a un solo host), Q5 (chiave del vault in un file 0600
sul server, master password opzionale), Q6 (sospensione spenta di default sul
server). Le altre restano aperte.

| # | Domanda | Perché è aperta | Chi decide / cosa serve |
|---|---|---|---|
| Q1 | Adottare la strategia B (Herdr come backend dei server) | Decisione con dipendenza esterna; i punteggi di A, B, C sono vicini | Proprietario. Proposta in `specs/adr/0131-*` |
| Q2 | Paseo resta il riferimento "nei dubbi si fa come Paseo"? | Paseo guida Claude con l'Agent SDK, che per prodotti di terzi richiede chiavi API ([11a](11a-providers-and-licenses.md)); Qursor guida la TUI | Proprietario. Proposta: Paseo resta il riferimento per trasporti, pairing e versioni; non per il modo di guidare gli agenti |
| Q3 | Windows locale passa a Herdr? | Herdr supporta Windows x64, non provato; il backend nativo su Windows funziona (ADR-0130) | Uno spike Windows uguale a questo, dopo l'MVP |
| Q4 | Un DB per host: cosa resta all'app | Progetti e layout nell'app, il resto sull'host ([08](08-target-architecture.md)); un progetto può stare su più host? | Design della fase 2. Proposta: un progetto appartiene a un solo host |
| Q5 | Vault sul server: chiave in file 0600 o master password a ogni avvio | Senza app e senza portachiavi serve una delle due | Proprietario. Proposta: file 0600 di default, master password opzionale |
| Q6 | Timer di sospensione sul server | Regola "nessuna finestra = invisibile" sospenderebbe tutto | Proposta: spento sul server, configurabile |
| Q7 | Sandbox per agente (nascondere i socket di controllo) | Serve prima di un uso aziendale; bubblewrap non c'è su Windows/macOS | Dopo l'MVP; prima di Continuum per aziende |
| Q8 | Canale strutturato per approvazioni (hook Claude, notify Codex, eventi OpenCode) accanto al PTY | Utile per il telefono; da verificare contro i termini dei provider | Dopo l'MVP ([03](03-t3-code-analysis.md), "Coexistence") |
| Q9 | Chiedere a Herdr un'opzione per non esporre `HC_TERMINAL_SOCKET` ai terminali | Ridurrebbe R4 senza sandbox | Issue upstream, se B è approvata |
| Q10 | Termini Gemini, Grok e uso non presidiato con account personali | Pagine non raggiungibili o non chiare ([11a](11a-providers-and-licenses.md)) | Revisione legale prima di dichiarare il supporto |
| Q11 | Continuum come prodotto separato | Oggi è "core + Herdr su un host + installazione" | Quando servono ambienti creati e distrutti a richiesta |
| Q12 | Musl statico per `qursor-core` | Il binario è dinamico su glibc; per VPS vecchi conviene statico come Herdr | P4 |
