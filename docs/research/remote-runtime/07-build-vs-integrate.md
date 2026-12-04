# 07 — Build vs Buy vs Integrate

Scopo: confrontare quattro strategie per il runtime remoto e scegliere. Le prove
sono in `01`-`05` (codice) e in `15-poc-results.md` (spike). Le stime sono
intervalli in giorni/persona (gp) di uno sviluppatore che conosce già il codice.

## Le quattro strategie

| | Strategia | Chi possiede i PTY sul server | Chi possiede sessioni, policy, deleghe, MCP |
|---|---|---|---|
| **A** | Runtime proprietario completo (fase 2 + approccio C, "terminal worker" nostro) | `qursor-core` + un nostro holder | `qursor-core` |
| **B** | Herdr come execution backend | herdr-core (holder) | `qursor-core` |
| **C** | Integrazione selettiva: portare in `qursor-core` il *design* (e se utile il codice, Apache-2.0) degli holder di Herdr | `qursor-core` + holder portato | `qursor-core` |
| **D** | Herdr come runtime principale, Qursor come suo client | herdr-core | nessuno: da ricostruire attorno a Herdr |

Cosa **non** è in discussione (vale per tutte): `qursor-core` contiene molto più
dei PTY. Registro agenti, hook, server MCP per sessione, policy dei terminali
prestati (ADR-0110), deleghe con conferma umana (ADR-0119/0125/0126), pool SSH e
vault (ADR-0105/0106), attenzione, sospensione (ADR-0128). Herdr non ha nulla di
questo ([02](02-herdr-analysis.md) §1, CONTRIBUTING di Herdr: "We don't add
per-agent integrations or hooks").

## Punteggi (1-10)

| Criterio | A | B | C | D |
|---|---|---|---|---|
| Fattibilità tecnica | 8 | 9 | 8 | 5 |
| Time to market | 4 | 7 | 5 | 5 |
| Mantenibilità | 5 | 8 | 6 | 5 |
| Compatibilità col codice esistente | 9 | 8 | 8 | 3 |
| Indipendenza tecnologica | 10 | 6 | 9 | 3 |
| Performance | 7 | 8 | 7 | 8 |
| Security | 7 | 6 | 7 | 3 |
| Extensibility | 8 | 8 | 8 | 4 |
| Portabilità | 6 | 8 | 7 | 8 |
| Compatibilità Windows | 8 | 7 | 8 | 6 |
| Compatibilità Linux ARM64 | 7 | 9 | 7 | 9 |
| Rischio upstream (10 = basso) | 10 | 5 | 9 | 3 |
| Sostenibilità a lungo termine | 6 | 7 | 7 | 4 |
| Valore strategico | 6 | 8 | 7 | 4 |
| **Totale (su 140)** | **101** | **104** | **103** | **70** |

**Lettura onesta:** A, B e C sono vicini. I punteggi non bastano per decidere.
Decidono le priorità del brief (§20): 2. evidenza sperimentale, 4. riutilizzo,
5. meno codice da mantenere. Solo B ha superato uno spike (20 controlli, 0
fallimenti). B toglie più codice da scrivere e da mantenere. D è chiaramente
peggiore.

Motivi dei punteggi più discutibili:

- **Performance B 8.** Herdr consegna l'eco in 1,1 ms p50 su SSH loopback e
  aggiunge circa 2 ms sopra un RTT di 30 ms (M02). In B l'app riceve i byte da
  `qursor-core`, che fa da relay: un salto in più su loopback del server. Il
  coalescer a 16 ms di Qursor resta una scelta nostra, non un limite di Herdr.
- **Security B 6, D 3.** Herdr non ha autenticazione oltre i permessi del socket
  e mette `HC_TERMINAL_SOCKET` nell'ambiente di ogni terminale. Lo spike conferma
  che non si può togliere con `env` (§ "Rischi" sotto). In B il limite è uguale a
  quello di oggi (gli agenti leggono già `core.json`). In D Qursor non ha nessun
  punto dove applicare policy e conferme.
- **Rischio upstream B 5.** Un maintainer scrive 203 commit su 259. Storia
  pubblica di 6 settimane, 14 release, versione 0.x. Il protocollo è "preview,
  generation 1" ma "cresce soltanto", con un test contro `released.openrpc.json`.
- **Windows B 7.** Herdr supporta Windows x64 (ConPTY in DLL propria, named
  pipe). Non l'abbiamo provato. In B Windows locale resta sul backend nativo di
  oggi (ADR-0130) finché un test non dice altro.

## Stime

| | A | B | C | D |
|---|---|---|---|---|
| gp fino all'MVP remoto ([13](13-migration-roadmap.md)) | 48-81 | 41-67 | 43-72 | 60-100+ |
| di cui: strato PTY/sopravvivenza sul server | 21-37 | 14-23 | 16-28 | 20-35 (ma va ricostruito il control plane) |
| Codice esistente eliminabile | 0 | 1,5-3k righe subito (vedi sotto); 2-4k con B2 | 0 | la maggior parte del core (e va riscritta) |
| Codice futuro evitato | 0 | 4-7k righe (holder, #12, #21, gran parte di #23) | 1-2k (il design c'è) | idem B |
| Nuove dipendenze | nessuna | binario `herdr-core` fissato (8,6 MB statico) | nessuna | Herdr per tutto |
| Rischio di regressione | medio (nuovo processo nostro) | medio (nuovo backend dietro trait esistenti) | medio | alto |
| Manutenzione annua stimata | alta: holder, drain, snapshot, systemd, kill su 3 OS | bassa-media: aggiornare il pin e il test di conformità | media-alta | alta |

**A-minimo** (core sul server senza sopravvivenza dei PTY agli aggiornamenti
del core): 32-53 gp. Arriva prima all'MVP, ma ogni aggiornamento del core sul
server ferma tutte le sessioni. Claude riprende con `--resume`; Codex, OpenCode
e le shell si perdono (#23). Non lo raccomandiamo per un server sempre acceso.

### Cosa B elimina o rende inutile (con riferimenti)

Codice esistente (`crates/qursor-core/src/services/`), solo sui server Linux in
B1, ovunque se Windows passa a Herdr:

- spawn PTY, thread lettore, kill dell'albero di processi in `terminal.rs`
  (6.572 righe in tutto; la parte PTY è una frazione, stimata 1-2k);
- `screen.rs` (337) e lo snapshot `vt100` in B2: Herdr ha libghostty-vt, che
  ripristina anche le TUI a schermo intero (T18). Chiude #21 senza
  `alacritty_terminal`;
- `osc_title.rs` (454) in B2: Herdr manda l'evento `title`;
- parte di `term_capture.rs` (453): `terminal.read` dà il testo dello schermo.

Lavoro pianificato che diventa inutile: approccio C della fase 1 (terminal
worker), #12 (kill del gruppo su Unix: Herdr manda HUP→TERM→KILL ai gruppi, T12),
la parte Linux di #16 (`systemd-run --user`, `KillMode=process`, linger), #21, e
la parte "PTY vivi durante l'aggiornamento" di #23 (T15).

Cosa resta nostro anche con B: tutto il resto del core (circa 30k righe), il
protocollo app↔core, gli hook degli agenti, i server MCP, la sospensione, le
routine, il vault, SSH.

## Perché non D

D vuol dire: l'app parla direttamente con Herdr, `qursor-core` sparisce. Allora:

1. Policy (ADR-0110), conferma delle deleghe (ADR-0119), approvazioni,
   strumenti MCP e hook non hanno più un posto. Herdr non ha estensioni lato
   server, e i suoi agenti possono già delegare senza chiedere (`hc run` dentro
   un terminale crea un figlio; [02](02-herdr-analysis.md) §1).
2. L'unico posto per questa logica diventerebbe l'app. Ma l'app è chiusa
   proprio nello scenario che vogliamo (§13 del brief, punto 8-9). Quindi la
   logica tornerebbe in un processo sul server: cioè di nuovo `qursor-core`.

D quindi si riduce a B con più lavoro. Le quattro verbi del prodotto
(supervisionare, decidere, rivedere, fissare le regole; `AGENTS.md`) hanno
bisogno di un control plane che Herdr non offre.

## Perché B e non C

Un fatto in più, misurato: il backend PTY nativo su Linux non è pronto. Nove
test di `qursor-core` su 708 falliscono su Linux, tra cui la perdita
dell'output di un processo breve (#25, [15](15-poc-results.md)). Con A o C va
prima corretto e reso robusto; con B, sul server, quel path non si usa.

C porta il design degli holder dentro `qursor-core`. È la strada giusta se Herdr
sparisce o cambia licenza. Ma oggi costa 2-5 gp in più per l'MVP e molto di più
in manutenzione: Herdr ha già speso il lavoro sui casi difficili (adozione dopo
crash, drain per versione, `sweep.rs` con token ereditati, snapshot esatti vs
inesatti, systemd-run, ConPTY). B mantiene C come **via d'uscita a basso costo**:
l'integrazione tocca circa 10 metodi del protocollo, e il codice di Herdr è
Apache-2.0, quindi si può portare con le note di licenza. Stima dell'uscita
B→C: 15-25 gp, gli stessi di C oggi.

## Rischi principali di B e mitigazioni

| Rischio | Evidenza | Mitigazione |
|---|---|---|
| Upstream con un solo maintainer, 0.x | [02](02-herdr-analysis.md) §7 | Versione fissata e distribuita con Qursor; test di conformità (lo spike portato in un test d'integrazione Rust); uscita B→C pronta |
| API cambia | "cresce soltanto", generation 1 | Leggere `hello.generation` e `methods`; rifiutare con un messaggio chiaro; usare solo 10 metodi |
| Agenti controllano il runtime via `HC_TERMINAL_SOCKET` | Verificato: la variabile resta anche con `env` vuoto | Stesso limite di oggi (`core.json` leggibile). Documentato in [11](11-security-model.md). Dopo l'MVP: sandbox per agente che nasconde `/run/user/<uid>/herdr-core` (bubblewrap) |
| Doppia verità sullo stato dei terminali | qursor-core e Herdr | Herdr è la fonte per processi e schermo; `qursor-core` tiene solo la mappa sessione→indirizzo nelle *labels* di Herdr ([08](08-target-architecture.md)) |
| Porte e token MCP/hook "cotti" nel comando dell'agente | [01](01-current-architecture.md) §7 | Porte e token stabili, salvati nel DB, riusati dal core riavviato |
| Telemetria | herdr-core: nessuna (grep); herdr-app: sì | Usiamo solo herdr-core |
