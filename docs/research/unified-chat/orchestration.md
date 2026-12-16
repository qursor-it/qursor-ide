# Una chat per progetto e più agenti per conversazione

Studio del 16 dicembre 2026 su feat/agent-map. Proposta da validare, senza modifiche al runtime. Ogni progetto può avere più conversazioni. Ogni conversazione ha una sola vista principale.

## Decisione proposta

Locus possiede identità, storico e supervisione del lavoro. Ogni CLI possiede il proprio login e le proprie sessioni. Tenere separati tre gesti.

- Cambiare modello o provider modifica il destinatario del prossimo messaggio principale. I lavori già avviati mantengono assegnazione e profilo.
- Delegare crea un incarico figlio con id, istruzioni, destinatario, autorizzazioni e stato propri. Il responsabile della conversazione rimane lo stesso.
- Un subagent avviato internamente da una CLI appartiene a quella CLI. Visualizzarlo quando viene segnalato, senza duplicare il processo né promettere di poterlo fermare singolarmente.

## Confronto delle implementazioni

| Riferimento esaminato | Cosa riusare in Locus | Limite |
| --- | --- | --- |
| [T3 Code, regole dei provider](https://github.com/pingdotgg/t3code/blob/main/docs/internals/03_providers.md) e [contratto TypeScript](https://github.com/pingdotgg/t3code/blob/main/packages/provider-core/src/server/ProviderAdapter.ts) | ID interni stabili, istanza distinta per profilo, capacità dichiarate e correlazione degli eventi. La fine del lavoro di un figlio non conclude il turno principale. | Riprendere il contratto concettuale in Rust. Importare il server TypeScript duplicherebbe la gestione dei processi già presente. |
| [Zed, agenti esterni](https://zed.dev/docs/ai/external-agents) e [associazione dei figli](https://github.com/zed-industries/zed/blob/main/crates/acp_thread/src/subagents.rs) | Un pannello comune con titolo, descrizione, directory e possibilità di annullamento per ogni figlio segnalato. | Un figlio segnalato da ACP non garantisce di poter avviare un agente arbitrario di un altro provider. |
| [OpenCode, agenti](https://opencode.ai/docs/agents/) | Ruolo, modello e strumenti separati. Le istruzioni del ruolo possono avere un modello proprio o ereditare il modello principale. | Per deleghe tra fornitori richiedere un destinatario esplicito, senza cambiare account in autonomia. |
| [Pi, estensione di esempio](https://raw.githubusercontent.com/badlogic/pi-mono/main/packages/coding-agent/examples/extensions/subagent/index.ts) | Avvio separato, scelta del modello e degli strumenti, coda con concorrenza limitata e restituzione sintetica dei risultati. | È un esempio per processi Pi. Evitare di importarne il ciclo di esecuzione o di assumere che gestisca le nostre subscription. |
| [Vibe Kanban, workspace manager](https://github.com/BloopAI/vibe-kanban/blob/main/crates/workspace-manager/src/workspace_manager.rs) | Separare la gestione del checkout dalla vita della chat e creare worktree dedicati per scritture concorrenti. | Un worktree separa i file versionati, non isola credenziali, rete o comandi. |
| [OpenAI Agents SDK, Agent.as_tool](https://github.com/openai/openai-agents-python/blob/main/src/agents/agent.py) | Un incarico può restituire un risultato al coordinatore senza passargli il controllo del dialogo. | Riprendere la semantica, senza aggiungere dipendenze Python o un secondo sistema di autenticazione. |

Per gli agenti ACP verificare la negoziazione prevista dalla [specifica sulle sessioni](https://agentclientprotocol.com/protocol/session-setup). Usare session/load solo se dichiarato. Per Codex mantenere app-server, per Claude la CLI ufficiale, per OpenCode e Antigravity gli adattatori ACP. Verificare su ogni combinazione profilo e versione le funzioni realmente supportate. Se manca una capacità, spiegarlo prima dell’invio.

## Cosa esiste già

- [F50 e F54](../../../specs/05-features.md) e [delegations.rs](../../../crates/locus-core/src/services/agent_tools/delegations.rs) coprono già destinatario, autorizzazione, proprietà del risultato, otto deleghe attive per genitore e divieto di deleghe ricorsive. Oggi la richiesta richiede una sessione viva e il risultato è consumato alla lettura o scade dopo dieci minuti. Conservare il comportamento MCP per i chiamanti esistenti. Registrare lo stato durevole prima di consegnare il risultato.
- [ChatDialog](../../../apps/desktop/src/components/chat/ChatDialog.tsx) indicizza lo storico per progetto e annulla il turno allo smontaggio. [Il backend attuale](../../../apps/desktop/src-tauri/src/commands/unified_chat/mod.rs) avvia un processo per turno. Spostare la proprietà delle esecuzioni nel core prima di eliminare il modal. Separare i tipi di dominio dagli eventi Tauri.
- [SessionTabs](../../../apps/desktop/src/components/layout/SessionTabs.tsx) combina terminali e pull request. Aggiungere la conversazione come tipo di scheda con id proprio. New chat, New session, pulsanti + e scorciatoie convergono sulla stessa apertura. Chiedere il progetto solo se manca. Mantenere la shell manuale separata.
- La preview Claude disabilita gli strumenti, Codex opera in sola lettura e il client ACP rifiuta le richieste di autorizzazione. Le autorizzazioni già concesse al runtime ACP possono comunque valere. Il semplice cambio di interfaccia non fornisce parità operativa.

## Contratto minimo

1. Una conversazione ha id, progetto, titolo e ultima selezione. Una sessione provider è legata a conversazione, profilo, directory, agente e id nativo opzionale. Al cambio di provider o profilo mostrare il testo da trasferire. Se si cambia modello nella stessa sessione verificare che la CLI lo permetta.
2. Ogni esecuzione ha id, turno di origine, eventuale genitore, profilo, modello, permessi, revisione di partenza e stato. In SQLite salvare messaggi, stati, decisioni e risultati. Ordinare gli eventi per sequenza, accorpare i frammenti di testo e deduplicare per id. La chiusura di una scheda scollega la vista. Stop interrompe il lavoro. Alla chiusura dell’app rispettare la terminazione dei processi. Dopo un arresto inatteso indicare il turno interrotto senza inviarlo due volte.
3. Prima fase manuale. Un chip nel composer sceglie agente, modello e incarico. Mostrare al mittente testo e allegati in uscita e quale riepilogo potrà tornare al provider principale. Il consenso alla delega e quello alla condivisione sono distinti. Un allegato può essere incluso soltanto con selezione esplicita. Un processo con accesso al progetto potrebbe leggere altri file, quindi un estratto limitato da solo non garantisce isolamento.
4. Mostrare le attività figlie sotto il turno di origine con stato, dettaglio, Stop e risultato. Se il principale ha già terminato o è cambiato, lasciare il risultato nella chat e proporre di usarlo al prossimo turno. Evitare una nuova chiamata fatturabile automatica. Per una sintesi richiesta esplicitamente raccogliere i risultati e avviare un solo turno di sintesi. Un errore non cancella le altre risposte.
5. Poi abilitare deleghe scelte dal modello tramite gli strumenti MCP di Locus solo dove la CLI li espone in modo controllato. Validare il chiamante nel core. Non interpretare prosa, citazioni o blocchi di codice come comandi. La delega manuale rimane disponibile indipendentemente dal supporto MCP.
6. Iniziare con revisioni senza scrittura solo dove il runtime le garantisce. Per modifiche simultanee usare worktree da una revisione concordata. Segnalare le modifiche locali escluse, serializzare se manca Git, mostrare diff e test prima dell’integrazione, conservare lavoro non integrato e chiedere conferma per azioni irreversibili. Le autorizzazioni restano legate a esecuzione, chiamata e cartella.

## Primo esperimento e criteri di uscita

Aprire due chat nello stesso progetto. Dalla prima, con Claude selezionato, incaricare Codex di esaminare un diff sintetico. Cambiare scheda mentre lavora, tornare, controllare il risultato e autorizzare il riepilogo verso Claude. Verificare che il provider principale resti Claude, la seconda chat sia intatta e il risultato compaia una volta sola. Ripetere con permesso negato, annullamento, profilo diverso, quota esaurita, riavvio e due figli che finiscono in ordine inverso. Nessun fallback API.

Migrare lo storico locale esistente una volta per progetto con verifica del conteggio e conservazione dell’originale fino a esito positivo. Tenere leggibili le sessioni storiche delle CLI. Rimuovere gli ingressi ai terminali provider quando lettura, modifica, comandi, approvazioni, ripresa e annullamento sono stati collaudati per le modalità pubblicizzate. Registrare una nuova decisione che sostituisca le parti interessate di ADR-0165 e ADR-0166 prima di cambiare il comportamento.

Ricerca statica su fonti pubbliche e codice locale. Le fonti esterne seguono rami mobili. Nessun benchmark o test di inferenza tra provider eseguito.
