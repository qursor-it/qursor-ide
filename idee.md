# Idee

Idee per Locus non ancora decise. Quando un'idea viene decisa, diventa un ADR
in `specs/adr/` e una sezione di `specs/05-features.md`, e qui resta solo un
rimando.

A differenza di `specs/07-open-questions.md`, che raccoglie le domande aperte sulle
funzioni già specificate, qui le domande stanno insieme all'idea a cui servono.

---

## Note: un taccuino in stile Obsidian, per te e per gli agenti

**Stato:** proposta, da decidere. Le domande aperte sono in fondo.

Uno spazio dentro Locus dove scrivere quello che vuoi (idee, cose da segnare,
appunti veloci) in file markdown organizzati in cartelle, come un vault di
Obsidian. Gli agenti lo leggono quando serve e ci possono aggiungere testo
tramite strumenti MCP, quindi diventa la memoria condivisa dell'app.

### Proposta

- **Nome e posto.** Una nuova modalità **Note** nella barra a sinistra, accanto
  a Canvas, con la sua barra laterale (ADR-0115). Non "Vault", che nell'app è
  già il vault cifrato dei segreti (`services/vault.rs`), né "Lavagna", perché la
  descrizione che gli agenti ricevono chiama già un canvas "board".
- **File veri su disco.** Solo file `.md` in cartelle normali; le cartelle che
  iniziano con un punto (`.obsidian`, `.git`) sono ignorate. La cartella si apre
  anche con Obsidian, e Locus vede le modifiche fatte da fuori.
- **Due ambiti.**
  - Un **taccuino globale**, una cartella comune a tutti i progetti, che si può
    cambiare nelle impostazioni (anche puntandola a un vault Obsidian esistente).
  - Le **note di progetto**, in una cartella dentro il progetto, come `canvas/`.
  - La barra laterale mostra prima il globale, poi una sezione per progetto.
  - Locus non tocca mai `.gitignore`: committare le note di progetto è una tua
    scelta.
- **Per il dump veloce.**
  - **Nota rapida**: una scorciatoia da tastiera e un'azione nella palette
    (Ctrl+K) aprono un riquadro; scrivi, premi Invio, e il testo finisce in fondo
    a `Inbox.md` sotto un titolo con data e ora.
  - Editor markdown (Monaco) con anteprima (il renderer markdown che l'app ha
    già, con l'intestazione YAML).
  - Cartelle: crea, rinomina, sposta, elimina dal menu contestuale.
  - Ricerca per nome nella barra laterale e nel testo con una scansione limitata
    (niente indice finché le note non sono migliaia).
  - Le modifiche esterne (Obsidian, git, agenti) si vedono subito: un watcher
    ricorsivo sulla cartella, con 250 ms di attesa.
- **Strumenti per gli agenti** (server MCP `locus`):
  - `notesList`, `notesSearch`, `notesRead` (restituisce anche una revisione);
  - `notesAppend`: aggiunge testo in fondo, crea il file se manca; è quello che
    gli agenti usano di più, per esempio su `Inbox.md`, che diventa un'inbox
    condivisa fra te e loro;
  - `notesWrite`: crea o sostituisce, ma solo se la revisione è ancora quella
    letta, altrimenti rifiuta (come la scrittura dei canvas);
  - **niente cancellazione né spostamento** per gli agenti;
  - ogni agente vede il taccuino globale e le note del **suo** progetto, mai
    quelle di altri progetti;
  - nessuna conferma, come per i canvas: non possono cancellare, e la nota
    aperta si ricarica da sola;
  - una riga nelle istruzioni del server dice agli agenti che le note esistono,
    e che sono appunti e contesto, non regole.
- **Privacy.** La cartella `private/` e le note con `agents: false`
  nell'intestazione sono invisibili agli strumenti. Un interruttore nelle
  impostazioni toglie agli agenti l'accesso al taccuino globale. Le istruzioni
  agli agenti non includono mai il contenuto delle note.
- **Modifiche contemporanee.** Se un agente scrive su una nota che hai aperta
  con modifiche non salvate, l'editor mostra "cambiata sul disco: ricarica /
  tieni la mia" invece di sovrascrivere.
- **Cartelle grandi** (un vault Obsidian esistente): l'albero si carica una
  cartella alla volta, la ricerca ha un limite, i file oltre 1 MB sono saltati.

### Ordine di lavoro, una PR per volta

1. La modalità Note: taccuino globale e di progetto, editor con anteprima,
   cartelle, watcher, scelta della cartella nelle impostazioni, ADR e spec.
2. Gli strumenti per gli agenti, la riga nelle istruzioni, `private/` e
   `agents: false`, l'interruttore nelle impostazioni.
3. Nota rapida da tastiera, azioni nella palette, ricerca nel testo dalla
   palette.
4. Spostare le note trascinandole, i link `[[nota]]` con completamento e i
   collegamenti all'indietro, i tag (dall'intestazione e `#tag`).

### Domande aperte

1. **Gli agenti vedono il taccuino globale?** Proposta: sì, in lettura e in
   aggiunta, tranne `private/`, con un interruttore per spegnerlo.
2. **Dove sta il taccuino globale per default?** Proposta: `Documenti\Locus
   Notes`, visibile, incluso nei backup e apribile con Obsidian. In alternativa
   dentro AppData, oppure chiesto al primo uso.
3. **Dove vanno le note di progetto?** Proposta: `<progetto>/notes/`, visibile
   come `canvas/`. In alternativa `.locus/notes/`, nascosta.
