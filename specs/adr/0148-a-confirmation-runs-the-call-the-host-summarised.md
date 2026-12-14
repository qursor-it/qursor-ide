# ADR-0148 — A confirmation runs the call the host summarised

**Status.** Accepted (2026-12-09). Decided by an independent agent while
planning Locus Mobile's answer cards. Refines ADR-0139 §6.

## Context

ADR-0139 §6 says the core issues a nonce with its own summary
(`confirm.prepare`), the phone signs it, and the core refuses the method without
the signature. Two things were open: how the signed call reaches the core, and
which of the "agent requests" need a signature. There are three kinds:

- an agent command on a server whose policy is `confirm` (`ConfirmEvent`,
  answered with `agentTerminal.answer`): only that policy ever asks, so every
  Run on one is the signed case;
- a delegation waiting for approval (`delegations.resolve`): a yes/no;
- an agent's own menu in its terminal: the host does not parse it; answering
  is typing under the lease.

A phone also had no way to list the confirmations already waiting: the core
replays them only to a desktop at its hello.

## Decision

1. `confirm.prepare {method, params}` → `{nonce, summary}`, for the methods in
   one list: `terminal.kill` (scope `lifecycle`) and `agentTerminal.answer`
   with `run: true` (scope `answer`). The core writes the summary from its own
   state (`End the claude session in /srv/shop`, `Kill the shell in …`,
   `Run on db-prod (production): …`, `Press keys on …`) and stores the call.
   One per connection, for 60 s: a second prepare replaces the first. A
   summary over 4096 bytes, or one with a control or bidi character (a cwd or
   command that would hide or reorder text), is refused: answer at the desk.
   What is signed is never cut short or escaped.
2. `confirm.run {nonce, sig}` verifies the per-use key's `Confirm` signature
   over the nonce and the summary, bound to the session, and then runs the
   stored call, not one the phone sends again. What runs is exactly what was
   shown. A nonce that is not the stored one is a `Conflict` and leaves the
   stored call waiting, so an old dialog cannot spend a new one. Any other
   failure (expired, bad signature, scope gone) spends the nonce.
3. A plain `agentTerminal.answer` from a phone with anything but `run: false`
   is refused (`denied:confirm` in the audit); No needs no check. Editing the
   command stays at the desk. `terminal.kill` stays out of the plain table.
4. Delegations are the unchecked yes/no cards. An agent's own menu is a row
   that opens its terminal.
5. `agentTerminal.pending` (scope `read`) lists the confirmations waiting, for
   a phone.

## Consequences

- The audit rows name the call and why: `ok:<method>`,
  `error:<kind>:<method>`, `denied:signature:<method>`, `denied:unknown`
  (not in the list), `denied:scope`, and `denied:confirm` (a plain Run).
- A phone with `lifecycle` but no `read` can end what it is shown elsewhere,
  but sees no cards.
- The biometric of S8 lives in the per-use key's signer; this flow does not
  change for it.
