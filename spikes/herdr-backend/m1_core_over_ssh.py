#!/usr/bin/env python3
"""M1: qursor-core as a server's service, reached only through an SSH tunnel.

Usage: m1_core_over_ssh.py <ssh-host-alias> <remote-port> [ssh-config]

The core must already run on the host:
  qursor-core --data-dir ~/.local/share/qursor --service --port <remote-port>
The secret is read over SSH from core.json (0600) and never printed.
Checks: hello through the tunnel, `features` says service, a shell starts,
the client leaves, the shell keeps running, a new client attaches and sees
the earlier output in the snapshot, a wrong protocol version is refused.
"""
import asyncio, json, socket, struct, subprocess, sys, time

import websockets

host, rport = sys.argv[1], int(sys.argv[2])
cfg = ["-F", sys.argv[3]] if len(sys.argv) > 3 else []
OUT, INP, SNAP_DATA = 1, 2, 5


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


def frame(op, slot, payload):
    return struct.pack(">BH", op, slot) + payload


async def rpc(ws, rid, method, params):
    await ws.send(json.dumps({"type": "request", "requestId": rid, "method": method, "params": params}))
    while True:
        m = await ws.recv()
        if isinstance(m, str):
            v = json.loads(m)
            if v.get("requestId") == rid:
                assert v["type"] == "response", v
                return v["result"]


async def hello(url, secret, version=1):
    ws = await websockets.connect(url, max_size=None)
    await ws.send(json.dumps({"type": "hello", "secret": secret, "clientId": "m1", "clientType": "cli",
                              "protocolVersion": version, "appVersion": "m1", "capabilities": []}))
    return ws


async def main():
    secret = json.loads(subprocess.check_output(
        ["ssh", *cfg, host, "cat ~/.local/share/qursor/core/core.json"]))["secret"]
    lport = free_port()
    tunnel = subprocess.Popen(["ssh", *cfg, "-N", "-o", "ExitOnForwardFailure=yes",
                               "-L", f"127.0.0.1:{lport}:127.0.0.1:{rport}", host])
    url = f"ws://127.0.0.1:{lport}/"
    results = {}
    try:
        for _ in range(50):
            try:
                socket.create_connection(("127.0.0.1", lport), 0.2).close(); break
            except OSError:
                time.sleep(0.1)
        t0 = time.perf_counter()
        ws = await hello(url, secret)
        info = json.loads(await ws.recv())
        results["hello_ms"] = round((time.perf_counter() - t0) * 1000, 1)
        results["server_info"] = info["type"] == "server_info"
        results["features_service"] = "service" in info.get("features", [])
        r = await rpc(ws, 1, "shell.spawn", {"clientKey": "shell:m1", "projectId": "m1",
                                             "cwd": "/tmp", "cols": 100, "rows": 30})
        tid, slot = r["id"], r["slot"]
        await ws.send(frame(INP, slot, b"for i in 1 2 3 4 5 6; do echo M1-TICK-$i; sleep 0.5; done\r"))
        await asyncio.sleep(0.6)
        await ws.close()
        await asyncio.sleep(3.5)  # ticks keep coming with no client

        t0 = time.perf_counter()
        ws = await hello(url, secret)
        await ws.recv()
        await ws.send(json.dumps({"type": "request", "requestId": 2, "method": "terminal.attach",
                                  "params": {"terminalId": tid, "snapshot": True}}))
        snap = b""
        deadline = time.time() + 5
        while time.time() < deadline and b"M1-TICK-6" not in snap:
            m = await asyncio.wait_for(ws.recv(), 5)
            if isinstance(m, bytes) and m[0] in (OUT, SNAP_DATA):
                snap += m[3:]
        results["reattach_ms"] = round((time.perf_counter() - t0) * 1000, 1)
        results["output_while_away"] = b"M1-TICK-6" in snap
        await rpc(ws, 3, "terminal.kill", {"id": tid})
        await ws.close()

        ws = await hello(url, secret, version=2)
        try:
            m = await asyncio.wait_for(ws.recv(), 5)
            results["wrong_version_refused"] = False
        except websockets.ConnectionClosed as e:
            results["wrong_version_refused"] = "not 2" in (e.rcvd.reason if e.rcvd else "")
    finally:
        tunnel.terminate()
    print(json.dumps(results, indent=2))
    sys.exit(0 if all(v for v in results.values() if isinstance(v, bool)) else 1)


if __name__ == "__main__":
    asyncio.run(main())
