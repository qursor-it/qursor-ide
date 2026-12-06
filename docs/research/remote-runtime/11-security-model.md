# 11 — Modello di sicurezza

Scopo: confini di sicurezza per l'MVP (un utente fidato, un VPS suo) e confini
da preparare per il futuro. Le fonti e le citazioni sono in
[11a](11a-providers-and-licenses.md). Questo non è un parere legale.

## Principio

Chi può parlare con il runtime ha una shell come l'utente del runtime. Vale per
Herdr ("Anyone who can connect to its API can run commands", `docs/security.md`),
per Paseo (`SECURITY.md`) e per `qursor-core` di oggi. Quindi:

- **Mai esporre in pubblico** l'API di `qursor-core` o il socket di Herdr.
- **Mai eseguire il runtime come root.** Un utente Linux dedicato, senza sudo.

## Trasporto per l'MVP: tunnel SSH

| Opzione | Pro | Contro | Scelta |
|---|---|---|---|
| **Tunnel SSH** verso `qursor-core` in loopback | Nessuna porta aperta; autenticazione, chiave host e cifratura di SSH; `russh` è già nel core (ADR-0105) | Serve un accesso SSH; il telefono non lo ha | **MVP** |
| TLS diretto con pairing | Niente SSH | Certificati, identità host, token per dispositivo da costruire | Dopo |
| Relay cifrato end-to-end (Noise NK, come Paseo) | Serve per il telefono; nessuna porta in ingresso | Un servizio da gestire; il relay di Paseo è Apache-2.0 e riusabile | Fase mobile |
| Tailscale / VPN | Semplice per chi la usa già | Dipende da un prodotto esterno | Documentato come alternativa |

Dettagli MVP:

- `qursor-core` sul server ascolta **solo** su `127.0.0.1` (oggi su porta
  casuale; sul server porta fissa o socket Unix) e mantiene il segreto del
  `hello` anche dietro SSH (difesa in profondità).
- L'app apre il tunnel con il pool `russh` del core locale (canale
  `direct-tcpip`), oppure `ssh -W 127.0.0.1:<porta>` come Paseo.
- Il controllo `Origin` resta come oggi: con un tunnel il client è sempre l'app.
- Identità dell'host: la chiave host SSH. Il `hostId` del core (già in
  `core/host-id`) si salva al primo collegamento; se cambia, l'app avvisa (regola
  Paseo "Host identity changed").

## Confini sul server

| Confine | Oggi | MVP | Dopo |
|---|---|---|---|
| Socket di Herdr | Cartella 0700, nessun token, nessun controllo `SO_PEERCRED` | Uguale: accettato, perché tutto gira come un utente | Sandbox per agente (bubblewrap) che nasconde `/run/user/<uid>/herdr-core` e `core.json` |
| `core.json` con il segreto | 0600, leggibile dagli agenti (stesso utente) | Uguale, documentato | Come sopra |
| Variabile `HC_TERMINAL_SOCKET` | — | **Presente in ogni terminale, non si toglie con `env`** (verificato nello spike) | La sandbox nasconde il socket; oppure chiedere a Herdr un'opzione |
| Credenziali dei provider | File delle CLI dell'utente | Qursor **non** li legge, non li copia, non li mette nel vault | Un utente Linux (o VM) per persona |
| Vault SSH | Portachiavi del sistema o master password | Sul server non c'è portachiavi: chiave in file 0600 oppure master password inviata dall'app una volta per sessione del core | — |
| Risorse | Nessun limite | Servizio `systemd --user` in uno *slice* con `MemoryMax`, `TasksMax`; Herdr usa già unità transitorie per core e holder | Uno *scope* per agente con limiti propri (come Orca) |
| Audit | Log del core | Log in append delle azioni (avvio, stop, approvazioni, deleghe), **mai** byte del terminale né segreti | Esportazione |

**Nota importante sul confine con gli agenti.** Oggi le policy di Qursor
(ADR-0110) e la conferma delle deleghe (ADR-0119) valgono per gli agenti che
usano gli strumenti MCP di Qursor. Un agente che vuole aggirarle può già leggere
`core.json`. Con Herdr la porta è più visibile: `HC_TERMINAL_SOCKET` e `hc
--skill` spiegano all'agente come controllare tutti i terminali. Il rischio
quindi non è nuovo, ma è più probabile per errore. Per l'MVP a utente singolo è
accettabile e va scritto nell'ADR. Prima di qualsiasi uso aziendale serve la
sandbox per agente.

## Agenti, prompt injection e deleghe

- **L'umano conferma ogni azione irreversibile**, anche nelle routine
  schedulate (`AGENTS.md`). Una routine non salta i permessi dell'agente di
  default.
- **Le deleghe passano da Qursor** (ADR-0119): un figlio non riceve mai più
  permessi del padre. Le deleghe dirette di Herdr (`hc run` dentro un terminale)
  non vanno pubblicizzate agli agenti di Qursor.
- **Prompt injection.** Un agente che legge contenuti esterni può essere
  istruito a usare il socket. Mitigazione reale solo con la sandbox per agente e
  con utenti separati. Per l'MVP: documentare, e tenere le policy dei terminali
  prestati (ADR-0110) come oggi.
- **Rete.** Nessuna limitazione di rete nell'MVP. Dopo: proxy in uscita per
  agente, come gli ambienti cloud con allowlist.

## Provider e abbonamenti (sintesi di [11a](11a-providers-and-licenses.md))

| Provider | VPS proprio con il proprio abbonamento | Routine non presidiate | Condividere l'account | Sotto un orchestratore |
|---|---|---|---|---|
| Claude Code (Pro/Max) | Consentito (binario non modificato, login proprio) | Consentito in principio; limiti per "uso individuale ordinario" | **Vietato** | Consentito se Qursor **non raccoglie, non salva, non intermedia** le credenziali |
| Claude Agent SDK | — | — | — | Prodotti di terzi: **chiavi API**, non login claude.ai |
| Codex CLI (ChatGPT) | Consentito (`codex login --device-auth`) | Percorso "avanzato"; chiave API consigliata | **Vietato**; non condividere `auth.json` tra macchine | Consentito [fonte secondaria] |
| Gemini CLI | Binario ufficiale OK | Non chiaro con account personale | — | Usare il suo OAuth da altro software è vietato |
| OpenCode | Con ChatGPT o chiavi API OK | — | — | Con abbonamento Claude: **vietato** |

Conseguenza per l'architettura: **guidare la TUI ufficiale in un PTY** è il
modo coerente con i termini di Anthropic per usare un abbonamento personale.
T3 Code e Paseo guidano Claude con l'Agent SDK ([03](03-t3-code-analysis.md),
[05](05-paseo-analysis.md)). È una differenza a favore dell'approccio
terminal-first di Qursor, da confermare con un legale prima di un uso
commerciale.

## Licenze

Qursor è MIT. herdr-core è Apache-2.0 (Ghostty vendorizzato: MIT): si può
eseguire come processo separato e distribuire con Qursor, includendo LICENSE e
le note (`hc --licenses`). Non usare il nome "Herdr". Paseo è Apache-2.0 dalla
0.7.0 (prima AGPL: non copiare da tag precedenti). T3 Code e Orca: MIT, ma con
telemetria attiva di default, che Qursor vieta. Da fare: `license = "MIT"` nei
`Cargo.toml` e un file di note di terze parti nell'archivio del server.
