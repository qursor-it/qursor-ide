# Unified Chat · guida alla preview

Apri **New chat**, seleziona un progetto locale registrato e scegli **Unified chat · Preview**. I pulsanti con i nomi degli agenti continuano ad aprire i terminali originali. Una cartella aperta temporaneamente non ha una cronologia persistente e usa il terminale.

## Prima dell'invio

Usa un progetto attendibile. Selezionare un agente avvia il controllo del suo catalogo e può caricarne la configurazione locale. Il controllo non invia il testo della bozza. La CLI gestisce l'identità, i permessi già concessi e il piano.

| Scelta | Prerequisito | Cosa verificare |
|---|---|---|
| Codex | CLI con accesso ChatGPT nel profilo del progetto | Il modello deve essere abilitato sull'account. Il thread richiede il provider OpenAI e la sandbox in sola lettura. |
| OpenCode Go | CLI con supporto ACP e piano Go collegato nella CLI | Seleziona un modello Go esplicito. La chiave salvata per leggere le quote in Locus non configura OpenCode. Controlla l'opzione di consumo del saldo. |
| Antigravity | CLI `agy` 1.5.22 o successiva con login Google | Verifica `agy usage --json` e l'impostazione dei crediti extra. La preview blocca l'avvio se uno dei gruppi risulta esaurito. |
| Claude Code | CLI originale con login al piano Claude | Scegli il modello predefinito, Sonnet, Opus o Haiku. La disponibilità dipende dal piano. Le chiavi API e le configurazioni di autenticazione alternative vengono rifiutate in questa modalità. |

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

La preview è pensata per consultazione e pianificazione. Rifiuta le richieste di autorizzazione inviate al client. Un agente ACP può eseguire azioni già consentite dalle sue impostazioni locali. Per interventi con approvazioni interattive rimane disponibile il terminale originale.

Su Windows, attiva Antigravity in **Settings → Usage → Taskbar widget**. Il tasto destro su Orbit richiede l'aggiornamento. Per le condizioni di lettura vedi [quote Antigravity](../antigravity-usage.md).

[Diario di progetto](PROGRESS.md) · [Decisione architetturale](../../../specs/adr/0165-local-structured-chat.md)

## Schermate

Esempi del renderer con dati sintetici. Le percentuali e le risposte servono a mostrare l’interfaccia.

- [Claude Code con immagine e file nella bozza](attachments.png)
- [Risposta con diff, codice e contesto](claude.png)
- [Immagine ricevuta da Codex dopo il cambio agente](result.png)
