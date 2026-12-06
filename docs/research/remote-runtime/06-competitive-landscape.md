# 06 — Panorama e differenziazione

Scopo: dire dove Qursor aggiunge valore reale e dove no. Evidenze e URL in
[06a](06a-landscape-evidence.md) (ricerca web) e in [02](02-herdr-analysis.md)-[05](05-paseo-analysis.md)
(codice).

## Il fatto principale

**L'esecuzione remota di un solo provider è già una funzione dei vendor.**
Claude Code ha `claude remote-control` con una modalità server (fino a 32
sessioni, una worktree per sessione, approvazioni dal telefono) e task
schedulati nel cloud. Codex ha connessioni remote via SSH e dal telefono, e un
app-server JSON-RPC. Herdr, Paseo, Orca e T3 Code risolvono la stessa cosa per
più agenti. "Agenti che girano su un VPS mentre il PC è spento" **non è
un'innovazione** e non va presentato come tale.

## Confronto con i progetti analizzati

| | Qursor (oggi + B) | T3 Code | Orca | Paseo | Herdr |
|---|---|---|---|---|---|
| Licenza | MIT | MIT (+ marchio rigido) | MIT | Apache-2.0 | Apache-2.0 |
| Telemetria | Nessuna (regola) | Sì, attiva | Sì (PostHog) | — | core: no; app: sì |
| Come guida gli agenti | TUI ufficiale nel PTY | Protocolli strutturati (Agent SDK, app-server) | PTY | Strutturato (Agent SDK, app-server, ACP) | PTY |
| Server headless | In progetto (P0-P4) | Sì | Sì (Beta) | Sì | Sì |
| PTY sopravvivono al riavvio del daemon | Con Herdr | No (ripresa del provider) | Sì | Sì | Sì |
| Mobile / relay | No | Sì | Sì | Sì | No (mesh "Home") |
| Policy e conferma umana delle deleghe | **Sì** (ADR-0110, 0119) | Approvazioni per tool | No | No | No (deleghe libere) |
| Runtime | Rust | Node + Effect | Node + Rust (helper) | Node | Rust |

**Svantaggi di Qursor:** niente mobile, niente pairing, niente server ancora;
path Linux mai eseguito; team piccolo; nessun canale strutturato per le
approvazioni.

**Vantaggi di Qursor:**

1. **TUI ufficiale nel PTY.** I termini di Anthropic vietano ai prodotti di
   terzi basati sull'Agent SDK di usare il login claude.ai, e da giugno 2026
   `claude -p` e l'Agent SDK pagano da un pool di crediti separato
   ([11a](11a-providers-and-licenses.md), [06a](06a-landscape-evidence.md)).
   T3 Code e Paseo usano l'Agent SDK. Qursor, che fa girare il binario non
   modificato con il login dell'utente, resta nel caso esplicitamente permesso.
   È un vantaggio reale ma dipende da termini che sono cambiati tre volte nel
   2026.
2. **Governance umana.** Conferma delle deleghe tra agenti, policy sui
   terminali prestati, "l'umano conferma ogni azione irreversibile".
3. **Multi-provider + open source + self-hosted** insieme. Ognuno dei tre
   esiste da solo; insieme sono rari (il più vicino è Superset, [06a](06a-landscape-evidence.md)).

## Direzioni di differenziazione

Classificazione: **gap** = nessuno lo fa bene in open source self-hosted;
**affollato** = esistono già molte soluzioni; **funzione** = manca a Qursor ma
è comune altrove.

| Direzione | Classe | Commento |
|---|---|---|
| Policy-based execution | **gap** | Prodotti enterprise a pagamento (Coder, Warp Oz, Ona); paper 2026 lo trattano come problema aperto |
| Auditability | **gap** | Come sopra, insieme alle policy |
| Usage-aware delegation | **gap** (piccolo) | Solo progetti hobby; dipende dai termini dei provider |
| Human approval workflows | funzione | Dal telefono lo fanno già i vendor, Happy, Omnara; il valore di Qursor è l'inbox unica tra provider |
| Cross-agent orchestration | affollato a metà | Deleghe via MCP esistono, ma in headless; deleghe come sessioni PTY visibili e approvabili sono rare |
| Scheduling avanzato | funzione | Cron è comune; Qursor ha già le routine (da spostare nel core) |
| Context portability | affollato | 8+ strumenti piccoli |
| Persistent project intelligence | affollato | Memorie dei vendor e progetti dedicati |
| Agent interoperability (MCP, ACP, A2A) | affollato | Standard esistenti: adottarli, non inventarne |
| AI safety / governance aziendale | affollato (closed) | Coder, Ona, GitHub Agent HQ |
| Integrazione con processi e infrastrutture | affollato | Idem |

## Direzione raccomandata

Le tre direzioni difendibili, in ordine:

1. **Un file di policy per progetto o server, applicato da `qursor-core`, più
   un log di audit in append**, valido per Claude, Codex e OpenCode. Si traduce
   nelle impostazioni di permesso di ogni CLI e si applica a livello di processo
   per ciò che la CLI non blocca da sola.
2. **Deleghe tra provider come sessioni PTY visibili** sul server dell'utente,
   con un'unica inbox di approvazioni raggiungibile da ogni dispositivo.
3. **Scheduling consapevole della quota**, solo con CLI ufficiali interattive e
   dopo una verifica dei termini.

Tutte e tre stanno nel **control plane** (`qursor-core`), non nel runtime di
esecuzione. Questo è il motivo strategico per riusare Herdr: il tempo che non si
spende su PTY, holder e snapshot si spende qui.

## Qursor Core oltre lo sviluppo software

Il control plane (sessioni persistenti, policy, approvazioni, audit, routine,
più provider) non ha nulla di specifico del codice, tranne worktree e bridge IDE.
Agenti amministrativi, di monitoraggio o di ricerca sullo stesso host sono
possibili senza cambiare l'architettura di [08](08-target-architecture.md). Due
condizioni prima di proporlo: la sandbox per agente ([11](11-security-model.md))
e i termini dei provider per usi non di sviluppo e non presidiati, che oggi non
sono chiari. Non è in nessuna fase della roadmap.
