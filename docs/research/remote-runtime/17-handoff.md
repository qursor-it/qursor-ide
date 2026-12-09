# 17 — Handoff (2026-12-09)

Stato del lavoro sul runtime remoto, per riprenderlo da un'altra macchina.

## Dove è il codice

- Tutto è in `develop` (merge della PR #29, `a29b5e7`). Il branch di lavoro
  `ccr-7e25a7f9-hmomgg` è uguale a `develop`.
- Niente è in `main`. Una PR `develop` → `main` e un tag `v*` (rilascio
  pubblico) chiedono il permesso esplicito del proprietario.
- Per riprendere, da un checkout locale:

  ```bash
  git fetch origin
  git worktree add ../qursor-remote -b feat/<slug> origin/develop
  cd ../qursor-remote && pnpm install
  ```

## Che cosa è fatto

| Fase | Fatto | Decisioni |
|---|---|---|
| P0 | Core autonomo su Linux: `--service`, `--port`, migrazione da solo, chiave del vault in file 0600, `hello` con versione | ADR-0131 |
| P1 | Backend herdr: terminali in herdr-core, label, riadozione dopo il riavvio del core con 2000 righe di storia, server MCP e bridge IDE di Claude sulla stessa porta e token, cartella di configurazione nella label `qursor.dir` | ADR-0131 |
| P2 | Un server diventa host solo per scelta della persona; tunnel SSH del core locale; schede sul core del server; banner "host irraggiungibile" e Riconnetti | ADR-0132 |
| P3 | Progetti e sessioni d'agente nel database del core dell'host; "New agent session…" con Browse via SFTP; "Sessions on this server…"; End session con conferma; Resume solo dalla persona; progetti dell'host nella barra Workspace mentre è connesso; pannelli "Not available on a remote host." | ADR-0136, ADR-0137, ADR-0138 |
| P4 | `scripts/server/install.sh` (pin di herdr con SHA-256, cartelle per versione, systemd, `--status`, `--rollback`, `--version`); rilascio Linux musl x86_64 e aarch64 con `SHA256SUMS` sui tag | ADR-0135 |

Le spec: F51 in `specs/05-features.md`; il core locale in
`docs/superpowers/specs/2026-11-26-local-core-design.md`; la tabella di stato in
[13](13-migration-roadmap.md).

## Come provare in locale

Il gate completo è in `AGENTS.md`. In più, per questo lavoro:

- **Test herdr.** Senza il binario i test passano senza fare niente:

  ```bash
  QURSOR_HERDR_BIN=/percorso/herdr-core cargo test -p qursor-core \
    --test herdr_integration --test herdr_ide_adoption
  ```

- **Un VPS simulato.** Un sshd locale su una porta alta, con un utente di
  prova. Il file di configurazione deve avere `Subsystem sftp internal-sftp`,
  altrimenti Browse e il pannello Files rispondono "sftp: Timeout". Sul lato
  server il core gira così:

  ```bash
  qursor-core --data-dir ~/.local/share/qursor --service --port 47823 \
    --herdr ~/.local/lib/qursor/herdr/0.1.23/herdr-core
  ```

  Un `claude` finto nel `PATH` dell'utente di prova basta per provare avvio,
  chiusura, riapertura, End session e Resume.
- **Build aarch64 senza runner ARM.** Con zig come linker, il wrapper deve
  togliere i `crt*.o` di Rust (`*/self-contained/crt*.o`), perché zig aggiunge
  i suoi. Il binario parte sotto `qemu-aarch64-static`. Il CI usa runner
  nativi e non ne ha bisogno.

## Limiti noti

- `services::files::tests::write_file_reports_an_unwritable_directory` fallisce
  da root (root ignora i permessi). Da utente normale passa.
- Nessun test cambia il profilo tra i due core. La label `qursor.dir` evita il
  problema, ma un test non lo prova.
- Non sappiamo per quanto tempo Claude riprova il bridge IDE. Se smette prima
  che il nuovo core parta, il bridge torna ma Claude non si collega di nuovo.
- Un host scollegato non mostra i suoi progetti. Le sessioni finite di un
  progetto dell'host non sono elencate.
- Profili sull'host: non fatti.
- Browse senza una scheda core aperta può lasciare viva per un po' una
  connessione SSH del pool.
- Il primo rilascio vero del workflow Linux non è ancora stato fatto (serve un
  tag `v*`).

## Prossimi passi

1. **P5**, con il proprietario: un VPS vero, l'accesso SSH, l'approvazione, e
   i login di Claude Code e Codex fatti dalla persona nel terminale. Poi le
   misure con la latenza reale e i test 1-7 e 9 di
   [14](14-poc-plan.md).
2. Il primo tag `v*`, solo con il permesso del proprietario.
3. La PR `develop` → `main`, solo con il permesso del proprietario.
4. Da decidere: un'app per telefono, proposta in [18](18-phone-app-proposal.md), rivista come Orca in [19](19-phone-app-orca-style.md); Orca o Qursor in [20](20-orca-or-qursor.md); controllo completo in [21](21-phone-full-control.md); app Android in [22](22-phone-android-stack.md) (vedi anche [04](04-orca-analysis.md) §5 e
   [03](03-t3-code-analysis.md)).

## Regole di lavoro usate

- Ogni decisione di design va a un agente indipendente, senza la nostra ipotesi.
  Un altro agente rivede ogni implementazione.
- Dopo ogni passo verificato: PR verso `develop`, merge con `merge` (non
  squash).
- Commit di codice e commit di documentazione separati.
- Nessun merge automatico in `main`, nessun force push, nessun branch
  cancellato, nessuna modifica a server, credenziali o configurazioni SSH reali
  senza approvazione. Qursor non raccoglie credenziali. Nessuna API di terminale
  esposta in pubblico.
- Un test che non è stato eseguito non è dichiarato passato.
