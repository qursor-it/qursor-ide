# 00 — Runtime remoto: riepilogo e raccomandazione

Data: 2026-12-04. Base: `develop` @ `12a7afc`. Branch di lavoro:
`ccr-7e25a7f9-hmomgg` (branch assegnato alla sessione; il nome proposto nel
brief, `research/remote-runtime-evaluation`, non era ammesso dall'ambiente).

## Raccomandazione

**Tenere `qursor-core` come control plane e usare herdr-core come piano di
esecuzione sui server Linux (strategia B, ADR-0131 proposto).**

- `qursor-core` **non** è in gran parte un duplicato di Herdr. Duplica lo strato
  terminale (spawn, lettura, kill, schermo: circa 2-4k righe delle 42,5k) e
  avrebbe duplicato ancora di più con il lavoro pianificato (terminal worker,
  #12, #16, #21, #23: stimato 4-7k righe). Il resto (hook, MCP, policy, deleghe
  con conferma umana, routine, vault, SSH, attenzione, sospensione) Herdr non lo
  ha e non vuole averlo.
- Usare Herdr **direttamente** dall'app (strategia D) toglierebbe a Qursor
  l'unico posto dove applicare policy e approvazioni, proprio quando l'app è
  chiusa. D ricostruirebbe `qursor-core` sotto un altro nome.
- L'app continua a parlare **solo** con `qursor-core`, con il protocollo v1 già
  esistente, attraverso un **tunnel SSH**. Nessun nuovo protocollo, nessuna
  "Runtime Interface" pubblica: il punto di inserimento è il trait PTY che il
  core usa già.
- Prima mossa, indipendente dalla scelta: rendere `qursor-core` capace di vivere
  da solo su Linux (fase P0). Oggi non partiva nemmeno: non compilava su Linux
  (corretto in `d178432`), senza l'app esce con codice 4, e 9 test su 708
  falliscono su Linux (#25).

I punteggi di A (runtime tutto nostro), B e C (portare il design di Herdr nel
core) sono vicini (101, 104, 103 su 140, [07](07-build-vs-integrate.md)).
Decidono l'evidenza sperimentale e il codice da mantenere: B è l'unica provata
(20 controlli, 0 fallimenti) e la più piccola da mantenere. L'uscita B→C costa
15-25 gp e resta aperta.

## Risposte alle domande del brief

| # | Domanda | Risposta breve | Dove |
|---|---|---|---|
| 1 | Quanto del runtime è già implementato? | In locale, la fase 1 è completa: il core possiede ogni PTY, parla WebSocket con l'app, fa snapshot, multi-client, sospensione, sopravvive all'app su Windows. Per un server: zero dei pezzi specifici; il path Linux non era mai stato eseguito | [01](01-current-architecture.md) |
| 2 | Quanto lavoro per renderlo headless? | Avvio autonomo su Linux: 5-8 gp (P0). MVP remoto completo: 41-67 gp con B | [13](13-migration-roadmap.md) |
| 3 | Herdr risolve i nostri problemi? | Sì per l'esecuzione: persistenza, riaggancio, multi-client, sopravvivenza a crash e aggiornamenti, kill del gruppo, TUI a schermo intero, SSH. No per il control plane, e non autentica i client | [02](02-herdr-analysis.md), [15](15-poc-results.md) |
| 4 | Cosa eliminare o riutilizzare? | Eliminare (sui server): spawn/lettura/kill PTY, `vt100`, `osc_title`, parte di `term_capture`; evitare terminal worker, #12, #21, gran parte di #23. Riutilizzare: tutto il resto del core e il protocollo v1 | [07](07-build-vs-integrate.md) |
| 5 | Ha ancora senso un Qursor Core proprietario? | Sì, come control plane. No come proprietario dei PTY sul server | [08](08-target-architecture.md) |
| 6 | Quali responsabilità tiene il core? | Sessioni, hook, MCP, policy, deleghe, approvazioni, routine, DB, vault/SSH, protocollo verso i client, traduzione degli eventi | [08](08-target-architecture.md) |
| 7 | Quale protocollo usa l'IDE? | Il v1 di oggi, con poche aggiunte additive (controllo versione, `features`, `seq` ed `events.since`, idempotenza), via tunnel SSH | [09](09-runtime-contract.md) |
| 8 | Quanto costa l'MVP remoto? | 41-67 gp (B); 48-81 (A); 32-53 per un A-minimo che perde le sessioni a ogni aggiornamento | [07](07-build-vs-integrate.md), [13](13-migration-roadmap.md) |
| 9 | Vantaggi/svantaggi rispetto a T3 Code e Orca? | Loro sono avanti su server headless, pairing, mobile, relay. Qursor ha: TUI ufficiale nel PTY (coerente con i termini Anthropic per gli abbonamenti, mentre T3 e Paseo usano l'Agent SDK), governance umana delle deleghe, binario Rust, nessuna telemetria | [06](06-competitive-landscape.md) |
| 10 | Direzione con più valore strategico? | Un control plane self-hosted che governa le CLI ufficiali di più provider sull'infrastruttura dell'utente: policy e audit unici, deleghe visibili e approvabili. L'esecuzione remota di un solo provider è già offerta dai vendor (Claude `remote-control`, Codex remoto), quindi da sola non è un vantaggio | [06](06-competitive-landscape.md) |

## Cosa è stato fatto in questa revisione

- Analisi del codice di Qursor e di cinque progetti esterni (Herdr core e app,
  T3 Code, Orca, Paseo), ognuno con commit SHA ([01](01-current-architecture.md)-[05](05-paseo-analysis.md)).
- Termini dei provider, login headless e licenze ([11a](11a-providers-and-licenses.md)).
- Spike riproducibile in `spikes/herdr-backend/` ([14](14-poc-plan.md), [15](15-poc-results.md)).
- Correzione di build: `qursor-core` compila su Linux (`d178432`).
- ADR proposto: `specs/adr/0131-herdr-core-runs-the-terminals-on-a-server.md`.

**Non fatto:** nessuna migrazione del runtime; nessuna dipendenza aggiunta al
prodotto; nessun test con agenti autenticati o su un VPS reale; Herdr non provato
su Windows e macOS ([15](15-poc-results.md) § "Cosa non è stato provato").

## Indice

| Doc | Scopo |
|---|---|
| [01](01-current-architecture.md) | Architettura attuale, componenti, protocollo, grafo delle dipendenze |
| [02](02-herdr-analysis.md) | Herdr: architettura, API, licenza, maturità, modalità d'integrazione |
| [03](03-t3-code-analysis.md) | T3 Code: approccio strutturato, approvazioni, remoto |
| [04](04-orca-analysis.md) | Orca: server headless, SSH, mobile, ambienti |
| [05](05-paseo-analysis.md) | Paseo: terminal worker, trasporti, pairing, versioni |
| [06](06-competitive-landscape.md) / [06a](06a-landscape-evidence.md) | Panorama e differenziazione; evidenze web |
| [07](07-build-vs-integrate.md) | Strategie A-D, punteggi, stime |
| [08](08-target-architecture.md) | Architettura target e fonte di verità per ogni dato |
| [09](09-runtime-contract.md) | Contratti v1 e Herdr, regole |
| [10](10-session-lifecycle.md) | Scenari del ciclo di vita |
| [11](11-security-model.md) / [11a](11a-providers-and-licenses.md) | Sicurezza; evidenze su provider e licenze |
| [12](12-deployment-strategy.md) | Installazione, servizio, aggiornamenti, compatibilità |
| [13](13-migration-roadmap.md) | Fasi, stime, rischi, rollback, test plan |
| [14](14-poc-plan.md) / [15](15-poc-results.md) | Piano e risultati dello spike |
| [16](16-open-questions.md) | Decisioni aperte |
| [17](17-handoff.md) | Handoff: stato, come provare, prossimi passi |
| [18](18-phone-app-proposal.md) | App per telefono: proposta, da decidere |
| [19](19-phone-app-orca-style.md) | App per telefono come Orca: proposta rivista |
| [20](20-orca-or-qursor.md) | Passare a Orca o tenere Qursor: raccomandazione |
| [21](21-phone-full-control.md) | Telefono come controllo completo: permessi, scrittura, conferme |
| [22](22-phone-android-stack.md) | Telefono: app Android con Tauri 2 (APK) |

Convenzione di lingua: i documenti di decisione sono in italiano; i rapporti di
analisi (01-05, 06a, 11a) restano in inglese, con una sintesi italiana in
testa. L'ADR è in inglese, come gli altri ADR.
