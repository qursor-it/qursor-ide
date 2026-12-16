# Chat unificata

Dal progetto usa **New chat** o **Ctrl+N**. La conversazione si apre in una scheda. Puoi cambiare agente durante la conversazione. Le cartelle temporanee non conservano la cronologia dopo il riavvio.

## Delegare un compito

1. In **Settings → Agents → Chat and subagents** scegli il provider principale, quello delle deleghe e il numero di subagenti simultanei (tre di default).
2. Premi **Delegate** e scegli modello e directory. Ogni incarico parte in **Auto** e ha una cronologia separata. **Include main context** prepara testo recente da controllare prima di inviarlo.
3. Per modifiche simultanee scegli worktree Git distinti già esistenti. Puoi cambiare scheda mentre gli agenti lavorano e fermarli con **Stop** o **Stop all**.
4. **Insert result in main** inserisce la risposta nella bozza principale. Controllala prima di inviarla. Le modifiche ai file restano nel worktree scelto.

## Prima dell'invio

Usa un progetto attendibile. Alla prima apertura della chat per ciascun progetto e worktree, Locus legge i cataloghi dei quattro provider e conserva i risultati nella finestra. Dopo aver installato una CLI o cambiato account, usa **Settings → Agents → Refresh providers and models**. Il controllo non invia il testo della bozza. La CLI gestisce l'identità, i permessi già concessi e il piano.

| Scelta | Prerequisito | Cosa verificare |
|---|---|---|
| Codex | CLI con accesso ChatGPT nel profilo del progetto | Il modello deve essere abilitato sull'account. In Auto su Windows serve una sandbox configurata per la scrittura. |
| OpenCode Go | CLI con supporto ACP e piano Go collegato nella CLI | Seleziona un modello Go esplicito. La chiave salvata per leggere le quote in Locus non configura OpenCode. Controlla l'opzione di consumo del saldo. |
| Antigravity | CLI `agy` 1.5.22 o successiva con login Google | Verifica `agy usage --json` e l'impostazione dei crediti extra. Locus blocca l'avvio se uno dei gruppi risulta esaurito. |
| Claude Code | CLI originale con login al piano Claude | Scegli tra i modelli e le versioni esposti dalla CLI installata. La disponibilità dipende dal piano. Le chiavi API e le configurazioni di autenticazione alternative vengono rifiutate in questa modalità. |

Locus non cambia provider da solo. Un catalogo disponibile non garantisce che l'account abbia accesso a ogni modello. Il fornitore può addebitare consumi extra se li hai abilitati. Per le condizioni e i riferimenti vedi [lo studio](providers.md).

## Immagini, allegati e codice

1. Posiziona il cursore nel messaggio e incolla uno screenshot con **Ctrl+V** su Windows o **Cmd+V** su macOS. Puoi anche premere **+** o trascinare file nella finestra della chat desktop.
2. Controlla la miniatura prima di inviare. Premi sulla miniatura per ingrandirla, **Esc** per tornare alla chat o **×** per rimuoverla dalla bozza.
3. Controlla l’agente selezionato. Il messaggio invia a quel destinatario i file della bozza, inclusi eventuali dati privati. Senza testo, la chat chiede di esaminare gli allegati.

Sono ammessi al massimo quattro file per turno. PNG, JPEG, GIF e WebP possono pesare fino a 5 MiB ciascuno, i documenti UTF-8 fino a 256 KiB complessivi, tutti gli allegati fino a 8 MiB totali. Il modello può imporre limiti inferiori. PDF e documenti binari non sono supportati.

Gli allegati restano disponibili nella chat aperta. I loro byte non entrano nella cronologia persistente e non vengono ritrasmessi nei turni successivi, nemmeno con **Share and send**. Il testo delle risposte può citarne il contenuto. I provider applicano le proprie regole di conservazione.

Le immagini inviate da Codex e dagli agenti ACP appaiono se il protocollo restituisce un formato supportato. Claude riceve immagini e risponde con testo. La chat non scarica immagini da collegamenti Markdown esterni. Sui blocchi di codice usa il pulsante di copia. I blocchi diff mostrano una proposta e lasciano invariati i file.

Le percentuali nell’intestazione indicano il consumo del piano quando disponibile. Per Claude si usa il profilo assegnato al progetto o il predefinito. Il cerchio vicino a **Send** indica il contesto dell’ultimo turno riportato dall’agente selezionato. Un trattino indica un dato assente.

## Cronologia e consenso

- **Send** invia la bozza e gli ultimi messaggi del solo agente selezionato. Cambiare modello nello stesso agente mantiene il contesto.
- **Share and send** può includere anche i messaggi recenti degli altri agenti. Il consenso vale per quel turno. Una risposta che cita informazioni condivise resta visibile nella cronologia del destinatario.
- Ogni turno parte da una nuova sessione della CLI. L'estratto precedente ha un limite di 32 KB e può consumare nuovamente quota. Non conserva lo stato interno degli strumenti.
- **Stop** interrompe il turno. Un errore o un'interruzione lascia la bozza modificabile. Se il controllo delle quote è già in corso, può richiedere qualche secondo prima di terminare.
- La cronologia locale del progetto conserva fino a 100 messaggi e 512 KiB. I dati sono nella memoria persistente della webview, senza cifratura aggiuntiva. Il filtro dei segreti riconoscibili è parziale. Evita di digitare credenziali.
- **Clear conversation** richiede conferma e cancella la cronologia locale. Le copie eventualmente conservate dalla CLI o dal fornitore hanno regole proprie.

## Limiti attuali

**Plan** chiede una proposta senza modifiche e rifiuta le richieste di autorizzazione. Resta attivo se cambi provider. Le regole locali degli agenti ACP continuano ad applicarsi.

In **Auto**, Codex può scrivere nel workspace senza chiedere conferma per ogni file. Claude Code può modificare file esistenti previa approvazione. Gli agenti ACP rispettano anche le autorizzazioni locali. Il cambio scheda conserva le richieste in corso. Alla chiusura dell’app i lavori si interrompono. Le sessioni storiche, Canvas e i server remoti possono ancora aprire terminali.

Su Windows, attiva Antigravity in **Settings → Usage → Taskbar widget**. Il tasto destro su Orbit richiede l'aggiornamento. Per le condizioni di lettura vedi [quote Antigravity](../antigravity-usage.md).

[Diario di progetto](PROGRESS.md) · [Decisione architetturale](../../../specs/adr/0165-local-structured-chat.md)

## Schermate

Esempi del renderer con dati sintetici. Le percentuali e le risposte servono a mostrare l’interfaccia.

- [Delega](delegate.png) · [Contesto](context.png) · [Risultato nella bozza principale](handoff.png)
- [Claude Code con immagine e file nella bozza](attachments.png)
- [Risposta con diff, codice e contesto](claude.png)
- [Immagine ricevuta da Codex dopo il cambio agente](result.png)
