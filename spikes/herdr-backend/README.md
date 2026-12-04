# Spike: herdr-core as the execution backend

Throwaway, isolated code for the remote-runtime evaluation
(`docs/research/remote-runtime/`, plan in `13-poc-plan.md`, results in
`14-poc-results.md`). Nothing in the app or in `qursor-core` imports it; delete
the folder to roll it back.

| File | What |
|---|---|
| `hc_client.py` | ~200-line client for herdr-core's framed JSON-RPC (generation 1), stdlib only |
| `spike.py` | the checks T01-T18 and metrics M01-M05; writes a JSON report |
| `mock_agent.py` | deterministic stand-in for an agent CLI (ticks, acks input, reports its size, has a grandchild) |
| `delay_proxy.py` | TCP proxy adding a fixed delay each way, used instead of `tc netem` |
| `results/` | the runs quoted in `14-poc-results.md` |

## Reproduce

On a disposable Linux box (the runs here used a cloud sandbox, never a real
server):

1. A user for the "VPS", e.g. `hcvps`, reachable with `ssh -F <cfg> vps` (key
   only). On a machine without systemd-logind create `/run/user/<uid>` (0700,
   owned by that user), which logind would create.
2. herdr-core 0.1.23 from `https://releases.herdr.dev/core/0.1.23/` checked
   against the SHA-256 in `core/latest.json`, copied to `~/.local/bin/herdr-core`
   of that user, and `mock_agent.py` copied to its home.
3. `python3 -I spike.py --ssh-config <cfg> --host vps --out results/x.json`
   (as root or the VPS user: the metrics read `/proc`).
4. With latency: `python3 -I delay_proxy.py --listen 2223 --to 127.0.0.1:2222 --delay-ms 15`
   and a `vps-wan` host on port 2223, then `--host vps-wan --only T02,M02,T03-T13`.

T17 kills every process of the VPS user, T16 kills its holder: run it only
against a user that exists for the spike.
