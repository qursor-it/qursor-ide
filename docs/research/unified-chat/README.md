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

Gli allegati restano disponibili nella chat aperta. I loro byte non entrano nella cronologia persistente e non vengono ritrasmessi nei turni successivi. Il testo delle risposte può citarne il contenuto. I provider applicano le proprie regole di conservazione.

Le immagini inviate da Codex e dagli agenti ACP appaiono se il protocollo restituisce un formato supportato. Claude riceve immagini e risponde con testo. La chat non scarica immagini da collegamenti Markdown esterni. Sui blocchi di codice usa il pulsante di copia. I blocchi diff mostrano una proposta e lasciano invariati i file.

Le percentuali nell’intestazione indicano il consumo del piano quando disponibile. Per Claude si usa il profilo assegnato al progetto o il predefinito. Il cerchio vicino a **Send** indica il contesto dell’ultimo turno riportato dall’agente selezionato. Un trattino indica un dato assente.

## Cronologia e consenso

- **Send** e **Invio** includono il testo recente della stessa conversazione, anche cambiando provider. Il cambio da solo non invia nulla.
- Sopra il prompt puoi vedere quali provider hanno contribuito al contesto. **Exclude** limita la cronologia al provider selezionato. **Include all** ripristina la condivisione. I subagenti mantengono conversazioni separate.
- Di default la CLI riceve fino a 32 KB di contesto recente. **Context and memory** mostra i messaggi prima del filtro e consente di attivare la memoria nativa sul thread. Una CLI compatibile può conservare la propria cronologia. Disconnettere la memoria o cancellare la chat non elimina i registri del provider.
- Durante un turno **Queue** accoda testo e **Steer** corregge un turno Codex già avviato. La coda è temporanea e attende che il thread sia attivo. Gli errori la sospendono. Nessun tentativo automatico dopo un errore.
- **Stop**, **Esc** o **Ctrl+C** interrompono il turno attivo e recuperano subito la bozza. Ctrl+C conserva la funzione di copia se hai selezionato testo.
- Espandi la riga sopra il prompt per vedere le ultime otto attività. Dopo 15 secondi di silenzio compare un avviso. Dopo 90 secondi senza aggiornamenti la chat richiede lo stop. Le approvazioni sospendono questo conteggio. Resta il limite totale di dieci minuti.
- Con la bozza vuota usa **Edit last message** e conferma con **Restore draft**. Locus rimuove dalla chat l’ultima coppia di messaggi e recupera il prompt con gli allegati ancora in memoria. I file modificati e i dati già inviati ai provider restano invariati.
- La cronologia locale conserva fino a 100 messaggi per thread in SQLite. Il filtro dei segreti riconoscibili è parziale. Evita di digitare credenziali.
- **Clear conversation** richiede conferma e cancella la cronologia locale. Le copie eventualmente conservate dalla CLI o dal fornitore hanno regole proprie.

## Limiti attuali

**Plan** chiede una proposta senza modifiche e rifiuta le richieste di autorizzazione. Resta attivo se cambi provider. Le regole locali degli agenti ACP continuano ad applicarsi.

In **Auto**, Codex può scrivere nel workspace senza chiedere conferma per ogni file. Claude Code può modificare file esistenti previa approvazione. Gli agenti ACP rispettano anche le autorizzazioni locali. Il cambio scheda conserva le richieste in corso. Alla chiusura dell’app i lavori si interrompono. Le sessioni storiche, Canvas e i server remoti possono ancora aprire terminali.

Su Windows, attiva Antigravity in **Settings → Usage → Taskbar widget**. Il tasto destro su Orbit richiede l'aggiornamento. Per le condizioni di lettura vedi [quote Antigravity](../antigravity-usage.md).

[Diario di progetto](PROGRESS.md) · [Decisione architetturale](../../../specs/adr/0165-local-structured-chat.md)

## Schermate

[Attività temporanee e avviso di attesa](activity.png)

[Chat in stile terminale e passaggio fra provider](terminal.png)

Esempi del renderer con dati sintetici. Le percentuali e le risposte servono a mostrare l’interfaccia.

- [Delega](delegate.png) · [Contesto](context.png) · [Risultato nella bozza principale](handoff.png)
- [Claude Code con immagine e file nella bozza](attachments.png)
- [Risposta con diff, codice e contesto](claude.png)
- [Immagine ricevuta da Codex dopo il cambio agente](result.png)

## Ripristino

**Fork chat here** apre una copia del testo fino alla risposta scelta. **Rewind conversation here** rimuove i messaggi successivi previa conferma. Entrambi lasciano invariati i file.

**Review changes** compare dopo un turno Auto completato quando il confronto locale trova modifiche supportate. Il confronto include anche le modifiche manuali avvenute durante il turno. Sono coperti i file di testo Git già tracciati fino a 256 KiB. File nuovi, ignorati, binari, collegamenti e alcuni nomi sensibili restano esclusi. Le copie sono temporanee, fino a 16 checkpoint complessivi e 32 MiB in memoria. La cattura può non riuscire su progetti grandi o durante operazioni Git. Una modifica successiva può impedire il ripristino. Ogni file viene sostituito singolarmente, quindi un errore del disco può interrompere un ripristino multiplo.

## Lavorare con più agenti

Scrivi un incarico per riga nella chat principale. Per esempio

    @codex Individua le query duplicate
    @claude Verifica gli stati di errore nella UI

Puoi usare anche @opencode e @antigravity. Con /team seguito da un obiettivo chiedi invece al provider corrente di proporre la suddivisione in modalità Plan. Questa richiesta usa il provider selezionato. Se la risposta rispetta il formato, si apre [Review team](team.png).

Controlla fino a otto incarichi, scegli modello, modalità e cartella per ciascuno, poi conferma con **Run team**. Ogni agente riceve il proprio incarico. Il limite di esecuzioni parallele si trova in Settings → Agents. Le attività Auto del gruppo nella stessa cartella partono una alla volta. **Collect results** prepara una bozza nella chat principale. Controllala prima di inviarla.

La ricerca modelli include i preferiti. Usa @ per cercare un percorso, le frecce su e giù per richiamare i messaggi e / per i comandi. /compact richiede un riepilogo.

Nei progetti registrati, dopo che il backend ha accettato il testo e il salvataggio locale è riuscito, la riapertura di un turno interrotto recupera il testo filtrato in bozza. Verifica eventuali modifiche ai file prima di riprovare. Non vengono ripristinati allegati, bozze non inviate o coda in memoria. Nessuna richiesta viene ritentata automaticamente.

## Modelli e limiti dei subagenti

In [Settings → Agents](routing.png) scegli modello, reasoning e massimo per ogni provider. Salva con Save. Le preferenze sono locali e non cambiano la chat principale.

    @codex Analizza i test
    @codex(high) Proponi una correzione
    @claude(sonnet, medium) Controlla la UI

Usa gli identificatori del catalogo del provider. Senza preferenze si applica il default della CLI dove disponibile. Se specifichi solo il livello senza modello, scegli un modello compatibile in Review team. Un limite richiede un livello esplicito supportato. Le proposte oltre il massimo vengono ridotte al livello più alto consentito e l'invio è bloccato se non ci sono livelli compatibili.

Smart routing è facoltativo e inizialmente disattivato. Attivandolo, /team include nella richiesta al pianificatore gli identificatori dei modelli disponibili e i livelli consentiti anche degli altri provider. La scelta resta una proposta da verificare prima di Run team. Il massimo limita il reasoning dei subagenti, non il consumo totale della subscription.
