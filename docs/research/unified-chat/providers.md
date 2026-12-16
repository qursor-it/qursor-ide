# Chat unificata · protocolli e abbonamenti

Ricerca del 16 dicembre 2026 su `feat/agent-map`. Questa è una proposta per il primo rilascio, distinta dall’elenco delle funzionalità già implementate. Le verifiche locali hanno riguardato i comandi e le versioni. Per confermare accesso e addebiti servono account idonei.

## Scelta proposta

Locus conserva la conversazione visibile. Ogni agente possiede le proprie sessioni, credenziali e regole sugli strumenti. Per il primo rilascio bastano due protocolli strutturati, Codex App Server e ACP. Claude Code può continuare a funzionare nel terminale. Il selettore deve indicare quali modalità sono effettivamente disponibili per il profilo attivo.

| Agente | Ingresso | Verifica prima di inviare |
|---|---|---|
| Codex | `codex app-server` su stdio | Leggere il tipo di account e richiedere ChatGPT per la modalità abbonamento. Verificare anche la configurazione del provider attivo. |
| OpenCode | `opencode acp` su stdio | Richiedere un modello Go esplicito, segnalare l’eventuale consumo del saldo e verificare la configurazione locale. |
| Antigravity | `agy acp` su stdio | Richiedere un account del piano Google e verificare le impostazioni dei crediti extra prima dell’uso. |
| Claude Code | Eseguibile ufficiale nel terminale | Autenticazione gestita dall’utente tramite Claude Code. Qualsiasi SDK nella chat richiede una decisione separata sulle credenziali. |

### Codex

[OpenAI distingue accesso ChatGPT e chiave API](https://developers.openai.com/codex/auth). Nel [protocollo App Server](https://developers.openai.com/codex/app-server) il primo scambio è `initialize` seguito da `initialized`. Leggere `account/read` con `refreshToken: false`, poi `model/list`. Un modello elencato può risultare indisponibile a un determinato account. Evitare una richiesta di inferenza come sonda.

- Aprire `thread/start` oppure `thread/resume` con lo stesso profilo. Usare `turn/start`, associare i delta a turno ed elemento e chiudere solo su `turn/completed` con stato finale. Per fermare usare `turn/interrupt`.
- Distinguere le richieste `item/commandExecution/requestApproval`, `item/fileChange/requestApproval` e `item/permissions/requestApproval`. Le prime due hanno decisioni tipizzate, la terza specifica i permessi concessi. Per negare quest’ultima restituire un insieme vuoto. Evitare autorizzazioni permanenti implicite.
- Il [lettore quote esistente](../../../apps/desktop/src-tauri/src/services/usage/codex_app_server.rs) è una base utile per avvio e terminazione. Una chat deve continuare a leggere richieste e notifiche durante l’attesa di una risposta.

### OpenCode e Antigravity

Seguire [inizializzazione ACP](https://agentclientprotocol.com/protocol/initialization) e [ciclo di un turno](https://agentclientprotocol.com/protocol/prompt-turn). Negoziare la versione 1 dichiarando solo le funzionalità implementate. Creare `session/new` con percorso assoluto verificato e nessun server MCP aggiuntivo. Leggere le opzioni della sessione e applicare `session/set_config_option` prima del prompt. Le opzioni di reasoning possono cambiare dopo la selezione del modello. Usare gli identificatori forniti dall’agente.

Il risultato di `session/prompt` contiene il motivo di arresto. Le risposte intermedie arrivano come `session/update`. `session/request_permission` è una richiesta con risposta obbligatoria. Usare un identificatore di opzione realmente offerto dall’agente o annullare. Con `session/cancel` invalidare anche tutte le decisioni pendenti. Chiudere esplicitamente le sessioni che dichiarano tale capacità.

- [OpenCode ACP](https://opencode.ai/docs/acp/) documenta un processo dedicato con trasporto locale. `session/load` riproduce i messaggi, `session/resume` riprende senza riprodurli. Controllare le capacità della versione installata. La configurazione della directory può caricare plugin, agenti e server MCP. Il progetto deve essere attendibile già prima di creare una sessione. Le [regole locali](https://opencode.ai/docs/permissions/) possono autorizzare azioni senza chiedere al client. La [documentazione Go](https://opencode.ai/docs/console/go/) distingue l’abbonamento dal saldo per i consumi oltre quota. Un prefisso di modello da solo non certifica la fatturazione. La presenza di una chiave nel lettore quote di Locus non dimostra che la CLI usi la stessa identità.
- [Antigravity ACP](https://antigravity.google/docs/ide/extensions/acp/) riutilizza l’accesso della CLI. La modalità predefinita rispetta le regole locali preesistenti. Non dichiarare che ogni scrittura comporti una conferma. [Google distingue](https://antigravity.google/docs/plans/) piano, crediti extra e uso di una chiave Gemini. Da [CLI 1.5.22](https://antigravity.google/docs/cli/commands/usage/) si possono leggere le quote con `agy usage --json`, comando indisponibile con chiave Gemini. Tenere separati polling e inferenza. Il successo del polling non dimostra l’assenza di addebiti supplementari.

### Claude Code

Le [condizioni Anthropic](https://code.claude.com/docs/en/legal-and-compliance) distinguono l’esecuzione del binario originale con login gestito dall’utente dall’offerta di un proprio login Claude.ai o dall’inoltro di richieste con credenziali degli utenti. Per un’integrazione SDK di terzi Anthropic indirizza verso chiavi API o provider cloud supportati. Verificare le condizioni commerciali prima della distribuzione. Locus non deve estrarre token, sostituire i metodi di autenticazione o presentare un adattatore SDK come incluso nel piano. Conservare il terminale e le azioni esplicite previste da [ADR-0091](../../../specs/adr/0091-answering-the-agent-from-outside-its-terminal.md).

## Cosa riprendere da Zed e T3 Code

[Zed](https://zed.dev/docs/ai/external-agents) mostra i thread esterni nello stesso pannello e lascia il runtime all’agente. Il [codice ACP di Zed](https://github.com/zed-industries/zed/blob/main/crates/acp_thread/src/acp_thread.rs) distingue opzioni con lo stesso tipo tramite ID. Locus deve conservare lo scope della decisione e il suo ID originale.

[T3 Code](https://github.com/pingdotgg/t3code) permette di cambiare modello nel thread. Il suo [contratto degli adattatori](https://github.com/pingdotgg/t3code/blob/main/docs/internals/03_providers.md) descrive capacità e permessi come proprietà esplicite. La [ricerca locale](../remote-runtime/03-t3-code-analysis.md) descrive la correlazione fra richiesta, sessione e turno. Riprendere questi concetti evita di aggiungere condizioni specifiche per provider in ogni componente grafico.

## Contratto minimo proposto per Locus

1. Identificare un segmento con conversazione, agente, profilo, progetto, directory ed eventuale ID nativo. Il cambio di agente vale per il nuovo segmento e lascia invariata l’assegnazione del progetto, come previsto da [ADR-0061](../../../specs/adr/0061-a-project-runs-one-profile-and-that-profile-names-its-agent.md). Evitare modifiche dirette agli archivi degli agenti secondo [ADR-0039](../../../specs/adr/0039-locus-writes-project-files-never-an-agents-store.md).
2. Esporre capacità verificate per ripresa, modelli, reasoning, allegati, richieste e annullamento. Se una funzione manca, disabilitarla seguendo [ADR-0060](../../../specs/adr/0060-an-agent-is-four-capabilities-each-of-which-may-be-absent.md). Un errore di accesso non attiva altri modelli, account o credenziali.
3. Tenere un solo turno attivo per conversazione. Associare ogni evento a segmento, turno e numero progressivo. Registrare un solo stato terminale. Dopo una disconnessione incerta non reinviare automaticamente il prompt. Applicare scadenze e terminazione dell’intero albero dei processi. Per sessioni persistenti rispettare la responsabilità del core definita da [ADR-0127](../../../specs/adr/0127-sessions-run-in-a-core-outside-the-app.md).
4. Quando cambia destinatario mostrare un’anteprima del testo trasferito, con agente, profilo e modello. L’utente può rimuovere testo e file o ripartire senza cronologia. Escludere credenziali, richieste di autorizzazione, deliberazioni interne e output grezzi. Nessun trasferimento automatico a quota esaurita.
5. Se Locus non può verificare l’isolamento o garantire una conferma per operazioni irreversibili, segnalare il limite e lasciare il controllo al terminale. Rifiutare i prompt di autorizzazione ACP da solo non rende un agente di sola lettura.

## Verifiche e limiti

Sulla macchina di sviluppo sono presenti Codex CLI 0.178.0, OpenCode 1.18.31 e Claude Code 2.1.348. I comandi di aiuto confermano la presenza di App Server e ACP rispettivamente in Codex e OpenCode. `agy` non risulta nel PATH di questa sessione. L’help di OpenCode espone opzioni di ascolto locale, quindi verificare con un test isolato il comportamento della versione effettivamente distribuita.

Prima di attivare ciascun adattatore provare account assente, modello rimosso, quota esaurita, richiesta di permesso inattesa, revoca durante un turno, interruzione, replay e chiusura dell’app. Verificare che un cambio di agente annullato non trasmetta dati e che la ripresa non duplichi i messaggi. Le prove con account reali devono essere distinte dai test di protocollo con dati sintetici.
