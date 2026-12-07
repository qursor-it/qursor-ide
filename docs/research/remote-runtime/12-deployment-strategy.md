# 12 — Deployment su VPS Linux

Scopo: il modo più semplice di installare, avviare, aggiornare e togliere il
runtime su un VPS. Niente Docker né Kubernetes obbligatori.

## Cosa si installa

| Elemento | Forma | Dove |
|---|---|---|
| `qursor-core` | Binario per `x86_64` e `aarch64`. musl statico come Herdr, pubblicato su ogni tag `v*` con `SHA256SUMS` ([ADR-0135](../../../specs/adr/0135-the-server-core-ships-as-a-static-musl-binary-on-the-release.md)) | `~/.local/share/qursor/core/bin/<versione>-<hash>/` (copia per versione, design fase 1 §1) |
| `herdr-core` | Binario statico musl ufficiale, **versione fissata da Qursor**, SHA-256 controllato | `~/.local/share/qursor/herdr/<versione>/herdr-core` |
| Servizio | Unità `systemd --user` `qursor-core.service`, `Restart=on-failure`, slice con limiti | `~/.config/systemd/user/` |
| Dati | `factorai.db`, `core/`, log | `~/.local/share/qursor/` |
| Config | `core.toml` (porta, timer di sospensione, percorso Herdr) | `~/.config/qursor/` |

Herdr **non** ha un'unità propria: `qursor-core` lo avvia (`herdr-core server
start`), e Herdr si mette da solo in unità transitorie `systemd-run --user` con
`KillMode=process` ([02](02-herdr-analysis.md) §1). Così un logout o la fine di
una sessione SSH non lo fermano. Serve il *linger*: `loginctl enable-linger
<utente>`, che l'installazione chiede in modo esplicito.

Senza systemd utente (container, alcune distro minime) Herdr dice "the core
ends with whatever started it". Nello spike il core è rimasto vivo lo stesso
(PPID 1 dopo la chiusura di SSH, [15](15-poc-results.md)), ma è un caso da non
supportare per l'MVP.

## Comandi (indicativi)

```bash
# sul VPS, come utente normale
curl -fsSLO https://raw.githubusercontent.com/qursor-it/qursor-ide/v<X.Y.Z>/scripts/server/install.sh
sh install.sh --version <X.Y.Z>   # scarica core (dal rilascio) + herdr fissato, controlla SHA-256
qursor-core install      # unità systemd --user, linger, prima migrazione del DB
qursor-core status       # servizio, versione, versione Herdr, sessioni vive, spazio
qursor-core logs         # journalctl --user -u qursor-core

# login degli agenti: lo fa l'utente, nel terminale, come documentato dai provider
claude            # /login
codex login --device-auth
```

Dal client: **Impostazioni → Host → Aggiungi** con `utente@host` (usa la config
SSH e l'agente SSH dell'utente, come i Server di ADR-0105). Comando CLI
equivalente, più tardi: `qursor connect utente@host`.

## Health check

`qursor-core status` e il metodo `core.info` ([09](09-runtime-contract.md))
riportano: processo vivo, DB aperto e migrato, Herdr raggiungibile
(`server.status`), holder e terminali vivi, spazio su disco, versione delle CLI
degli agenti trovate nel PATH.

## Aggiornamento e rollback

1. Il nuovo binario si copia accanto al vecchio (cartella per versione).
2. `qursor-core` si riavvia con il nuovo binario. **I processi degli agenti
   restano vivi** perché li tiene Herdr (T15: 0,42 s di interruzione, schermo
   esatto). I client si riconnettono da soli.
3. Il DB si migra solo con migrazioni additive (#23), così il rollback al
   binario precedente funziona.
4. Herdr si aggiorna a parte, quando Qursor alza la versione fissata, con
   `herdr-core update --from <nuovo>`: il vecchio holder va in DRAIN e i
   terminali vivi restano ([02](02-herdr-analysis.md) §1).
5. Rollback: rimettere il link sulla cartella precedente e riavviare il servizio.

Senza Herdr (strategia A-minimo) ogni aggiornamento del core ferma tutte le
sessioni del server.

## Container e sandbox

- Un'immagine Docker si può offrire dopo, come Paseo, ma **non** come requisito.
- In un container i login delle CLI vanno su un volume scrivibile, perché il
  refresh dei token riscrive i file ([11a](11a-providers-and-licenses.md)).
- Un container non tiene un agente lontano dalle credenziali che contiene.

## Matrice di compatibilità

| | Linux x86_64 | Linux aarch64 | macOS | Windows x64 |
|---|---|---|---|---|
| herdr-core (release ufficiale) | Sì, statico | Sì, statico | Sì | Sì (ConPTY in DLL propria) |
| `qursor-core` come server | Compila (dopo `d178432`); provato nello spike solo l'avvio (esce con codice 4 senza DB) | Da compilare (dipendenze pure Rust + `ring`) | Fuori MVP | Fuori MVP (lato server) |
| `qursor-core` locale (oggi) | Mai verificato (#7, #20) | — | Mai verificato | Verificato (ADR-0130) |
| Backend Herdr in `qursor-core` | MVP | MVP | Dopo | Da valutare |
| Client Qursor IDE verso host remoto | Sì | — | Sì | Sì (obiettivo MVP) |

## Stato (2026-12-05)

Implementato in `scripts/server/install.sh`: herdr-core 0.1.23 fissato con
SHA-256 per x86_64 e aarch64 (scaricato senza la query string che conta i
download), licenza e notice installati con il binario, core in
`~/.local/lib/qursor/core/<sha12>/` con i link `current` e `previous`, unità
`systemd --user` con `KillMode=process`, `--status` e `--rollback`. Lo script
non abilita il linger (serve un amministratore): stampa il comando. Provato sul
VPS simulato senza systemd ([15](15-poc-results.md) § M2). Il binario
`qursor-core` per Linux è sul rilascio di ogni tag `v*` (x86_64 e aarch64, musl
statico, `SHA256SUMS`): `install.sh --version <X.Y.Z>` lo scarica e lo controlla
(ADR-0135). `--core <percorso> --sha256 <hex>` resta per un server senza rete.
