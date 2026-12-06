#!/usr/bin/env python3
"""M2: updating qursor-core on a server keeps a running session (MVP test 8).

Usage: m2_update_keeps_sessions.py <ssh-host-alias> <remote-port> <new-core-binary> [ssh-config]

The installed core must run with --herdr (scripts/server/install.sh). Steps:
a shell starts a loop that prints a tick every 0.5 s; the core is stopped
with keepTerminals; install.sh installs the new binary; the new core starts;
a client finds the same shell, its screen still has the old ticks and new
ones keep coming. Then install.sh --rollback goes back to the old version.
"""
import asyncio, json, re, subprocess, sys, time

import websockets

sys.argv, extra = sys.argv[:3] + sys.argv[4:], sys.argv[3]
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from m1_core_over_ssh import cfg, free_port, frame, hello, host, rpc, rport, INP, OUT, SNAP_DATA  # noqa: E402

START = ("export XDG_RUNTIME_DIR=/run/user/$(id -u); nohup ~/.local/lib/qursor/core/current/qursor-core "
         "--data-dir ~/.local/share/qursor --service --port {p} "
         "--herdr ~/.local/lib/qursor/herdr/0.1.23/herdr-core >/dev/null 2>&1 </dev/null & sleep 2")


def ssh(cmd, stdin=None):
    return subprocess.run(["ssh", *cfg, host, cmd], input=stdin, capture_output=True, check=True).stdout


async def session(url, secret):
    ws = await hello(url, secret)
    await ws.recv()
    return ws


def ticks(text):
    return [int(n) for n in re.findall(rb"TICK-(\d+)", text)]


async def main():
    results = {}
    lport = free_port()
    tunnel = subprocess.Popen(["ssh", *cfg, "-N", "-L", f"127.0.0.1:{lport}:127.0.0.1:{rport}", host])
    url = f"ws://127.0.0.1:{lport}/"
    try:
        time.sleep(1)
        secret = json.loads(ssh("cat ~/.local/share/qursor/core/core.json"))["secret"]
        ws = await session(url, secret)
        r = await rpc(ws, 1, "shell.spawn", {"clientKey": "shell:m2", "projectId": "m2",
                                             "cwd": "/tmp", "cols": 100, "rows": 30})
        slot = r["slot"]
        await ws.send(frame(INP, slot, b"i=0; while :; do i=$((i+1)); echo TICK-$i; sleep 0.5; done\r"))
        await asyncio.sleep(2)
        await rpc(ws, 2, "core.shutdown", {"keepTerminals": True})
        await ws.close()
        before = ssh("readlink ~/.local/lib/qursor/core/current").strip()

        # The update: a new binary through the installer, then the new core.
        new = open(extra, "rb").read()
        sha = subprocess.run(["sha256sum", extra], capture_output=True, check=True).stdout.split()[0].decode()
        ssh("cat > ~/inst/qursor-core.new", stdin=new)
        t0 = time.perf_counter()
        ssh(f"sh ~/inst/install.sh --core ~/inst/qursor-core.new --sha256 {sha} --port {rport} >/dev/null")
        ssh(START.format(p=rport))
        after = ssh("readlink ~/.local/lib/qursor/core/current").strip()
        results["version_changed"] = before != after
        secret = json.loads(ssh("cat ~/.local/share/qursor/core/core.json"))["secret"]
        ws = await session(url, secret)
        results["update_to_reconnect_s"] = round(time.perf_counter() - t0, 2)
        listed = await rpc(ws, 3, "terminal.list", {})
        mine = [t for t in listed if t.get("clientKey") == "shell:m2"]
        results["session_kept"] = len(mine) == 1
        await ws.send(json.dumps({"type": "request", "requestId": 4, "method": "terminal.attach",
                                  "params": {"terminalId": mine[0]["id"], "snapshot": True}}))
        seen, deadline = b"", time.time() + 4
        while time.time() < deadline:
            try:
                m = await asyncio.wait_for(ws.recv(), 1)
            except asyncio.TimeoutError:
                continue
            if isinstance(m, bytes) and m[0] in (OUT, SNAP_DATA):
                seen += m[3:]
        n = ticks(seen)
        results["old_ticks_on_screen"] = bool(n) and min(n) <= 4
        # Ticks kept counting while no core ran: no restart from 1.
        results["loop_never_restarted"] = bool(n) and max(n) >= 8 and b"TICK-1\r" not in seen[-200:]
        await rpc(ws, 5, "terminal.kill", {"id": mine[0]["id"]})
        await ws.close()

        ssh("pkill -u $(id -u) -f '[q]ursor-core --data-dir'; sleep 1")
        out = ssh("sh ~/inst/install.sh --rollback").decode()
        results["rollback_restores_previous"] = ssh("readlink ~/.local/lib/qursor/core/current").strip() == before
        ssh(START.format(p=rport))
    finally:
        tunnel.terminate()
    print(json.dumps(results, indent=2))
    sys.exit(0 if all(v for v in results.values() if isinstance(v, bool)) else 1)


asyncio.run(main())
