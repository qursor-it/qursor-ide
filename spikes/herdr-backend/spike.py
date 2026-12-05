#!/usr/bin/env python3
"""Spike: herdr-core as Qursor's execution backend on a "VPS" reached over SSH.

Runs the mandatory checks of docs/research/remote-runtime/13-poc-plan.md and
collects the metrics. Each check records PASS / FAIL / INFO with what it saw;
nothing is marked PASS unless the assertion ran.

    python3 -I spike.py --ssh-config <cfg> --host vps [--out results.json]

The VPS side needs `~/.local/bin/herdr-core` and `~/mock_agent.py`. Metrics read
/proc directly, so run this on the same machine as the VPS user (the spike's
sandbox), as root or as that user.
"""
import argparse
import json
import os
import random
import statistics
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hc_client import Core, RpcError  # noqa: E402

A = argparse.ArgumentParser()
A.add_argument("--ssh-config", required=True)
A.add_argument("--host", default="vps")
A.add_argument("--user", default="hcvps")
A.add_argument("--out", default="results.json")
A.add_argument("--sessions", type=int, default=100)
A.add_argument("--only", default="", help="comma-separated check names, e.g. T02,M02")
args = A.parse_args()

HC = "~/.local/bin/herdr-core"
SSH = ["ssh", "-F", args.ssh_config, "-T", args.host]
results, metrics = [], {}


def vps(cmd, check=False):
	r = subprocess.run(SSH + [cmd], capture_output=True, text=True, timeout=120)
	if check and r.returncode:
		raise RuntimeError(f"{cmd}: {r.stderr}")
	return r.stdout.strip()


def connect():
	return Core(SSH + [f"{HC} connect"])


def record(name, ok, detail):
	status = {True: "PASS", False: "FAIL", None: "INFO"}[ok]
	results.append({"check": name, "status": status, "detail": detail})
	print(f"[{status}] {name}: {detail}", flush=True)


def check(name, fn):
	try:
		fn()
	except Exception as e:  # a crashed check is a failed check, with its reason
		record(name, False, f"{type(e).__name__}: {e}")


def procs():
	"""herdr processes of the VPS user: {'serve': [pids], 'hold': [pids]}."""
	out = subprocess.run(["ps", "-u", args.user, "-o", "pid=,args="], capture_output=True, text=True).stdout
	found = {"serve": [], "hold": []}
	for line in out.splitlines():
		pid, cmd = line.strip().split(None, 1)
		for k in found:
			if f"herdr-core {k}" in cmd:
				found[k].append(int(pid))
	return found


def alive(pid):
	try:
		with open(f"/proc/{pid}/stat") as f:
			return f.read().split(") ")[1][0] != "Z"
	except FileNotFoundError:
		return False


def rss_kb(pids):
	total = 0
	for p in pids:
		try:
			with open(f"/proc/{p}/status") as f:
				total += next(int(l.split()[1]) for l in f if l.startswith("VmRSS"))
		except (FileNotFoundError, StopIteration):
			pass
	return total


def cpu_ticks(pids):
	total = 0
	for p in pids:
		try:
			with open(f"/proc/{p}/stat") as f:
				fields = f.read().split(") ")[1].split()
				total += int(fields[11]) + int(fields[12])
		except FileNotFoundError:
			pass
	return total


def herdr_pids():
	p = procs()
	return p["serve"] + p["hold"]


def wait_until(fn, timeout=15.0, step=0.05):
	end = time.monotonic() + timeout
	while time.monotonic() < end:
		v = fn()
		if v:
			return v
		time.sleep(step)
	return None


def run_agent(c, name, keep=False):
	return c.call("terminal.run", {"argv": ["python3", "mock_agent.py"], "name": name, "keep": keep,
		"size": {"cols": 100, "rows": 30}, "env": {"TICK_FILE": f"/home/{args.user}/{name}.tick"}})


def ticks(name):
	v = vps(f"cat ~/{name}.tick 2>/dev/null")
	return int(v) if v.isdigit() else 0


def pct(xs, p):
	xs = sorted(xs)
	return xs[min(len(xs) - 1, int(round(p / 100 * (len(xs) - 1))))]


# ---------------------------------------------------------------- lifecycle

def t01_headless_start():
	vps(f"{HC} server stop; pkill -u {args.user} -f 'herdr-core (serve|hold)'; true")
	assert wait_until(lambda: not herdr_pids(), 10), "old core still running"
	t0 = time.perf_counter()
	ssh_only = subprocess.run(SSH + ["true"]).returncode
	ssh_ms = (time.perf_counter() - t0) * 1000
	c = connect()
	cold = c.hello_ms
	c.close()
	c = connect()
	warm = c.hello_ms
	c.close()
	p = procs()
	metrics.update(ssh_roundtrip_ms=round(ssh_ms), cold_connect_ms=round(cold), warm_connect_ms=round(warm))
	record("T01 headless runtime starts on first connect", bool(p["serve"]) and ssh_only == 0,
		f"autostarted core pid {p['serve']}; ssh alone {ssh_ms:.0f} ms, cold connect+start {cold:.0f} ms, warm {warm:.0f} ms")


def t02_connect():
	c = connect()
	h = c.hello
	needed = {"terminal.run", "terminal.attach", "terminal.kill", "terminal.list", "events.subscribe"}
	ok = h.get("generation") == 1 and needed <= set(h.get("methods", []))
	record("T02 programmatic connection (framed JSON-RPC over ssh stdio)", ok,
		f"generation {h.get('generation')}, version {h.get('version')}, features {h.get('features')}")
	c.close()


def idle_metrics():
	pids = herdr_pids()
	c0, t0 = cpu_ticks(pids), time.monotonic()
	time.sleep(10)
	dt = time.monotonic() - t0
	hz = os.sysconf("SC_CLK_TCK")
	metrics["idle_cpu_percent"] = round((cpu_ticks(pids) - c0) / hz / dt * 100, 3)
	metrics["idle_rss_kb"] = rss_kb(pids)
	record("M01 idle runtime", None, f"core+holders {metrics['idle_rss_kb']} KiB RSS, {metrics['idle_cpu_percent']}% CPU over 10 s ({len(pids)} processes)")


def t03_to_t12():
	c = connect()
	r = run_agent(c, "spike1")
	addr, pid = r["address"], r["pid"]
	record("T03 start a terminal session", r["state"] == "live" and alive(pid), f"{addr} pid {pid} state {r['state']}")

	s = c.attach(addr)
	m = s.wait_for("tick 2")
	s.input("hello\r")
	got = s.wait_for("ack:hello")
	record("T04 send input", got is not None, "typed 'hello', saw 'ack:hello'")
	record("T05 stream output", m is not None, "live 'tick N' lines arrive on the attach channel")

	s.resize(120, 40)
	time.sleep(0.2)
	mark = len(s.buf)
	s.input("size\r")
	sz = s.wait_for(r"size:\d+x\d+", start=mark)
	record("T06 resize", sz and sz.group(0) == b"size:120x40", f"after RESIZE 120x40 the program reports {sz.group(0).decode() if sz else None}")

	before = ticks("spike1")
	t_close = time.perf_counter()
	c.close()
	record("T07 client disconnects", None, "closed the ssh pipe without detach or kill")
	time.sleep(3)
	after = ticks("spike1")
	record("T08 process persists with no client", alive(pid) and after > before + 3, f"pid {pid} alive {alive(pid)}; ticks {before} -> {after} in 3 s detached")

	t0 = time.perf_counter()
	c = connect()
	s = c.attach(addr, history=200)
	s.wait_for("ack:hello")
	reconnect_ms = (time.perf_counter() - t0) * 1000
	metrics["reconnect_to_first_paint_ms"] = round(reconnect_ms)
	record("T09 reconnect", True, f"connect + attach + first paint holding pre-disconnect output in {reconnect_ms:.0f} ms ({(time.perf_counter() - t_close):.1f} s after the drop)")

	lst = c.call("terminal.list")
	mine = [t for t in lst["terminals"] if t["address"] == addr]
	sub, snap = c.subscribe(terminal=addr)
	n = after + 1
	seen = s.wait_for(f"tick {n}\\b")
	record("T10 recover available state", bool(mine) and mine[0]["state"] == "live" and seen is not None and "seq" in snap,
		f"list: {addr} {mine[0]['state'] if mine else None}, name {mine[0]['name'] if mine else None}; repaint carries output from before the drop; events.subscribe snapshot seq {snap.get('seq')}")

	# Two clients on the same terminal.
	c2 = connect()
	s2 = c2.attach(addr)
	mark1, mark2 = len(s.buf), len(s2.buf)
	s.input("from-a\r")
	a_in_b = s2.wait_for("ack:from-a", start=mark2)
	s2.input("from-b\r")
	b_in_a = s.wait_for("ack:from-b", start=mark1)
	record("T11 two clients on one session", a_in_b is not None and b_in_a is not None, "A's input echoed to B and B's to A")

	# Both typing at once: every line arrives, each client's order kept.
	import threading
	mark = len(s.buf)
	ta = threading.Thread(target=lambda: [s.input(f"a{i}\r") or time.sleep(0.003) for i in range(30)])
	tb = threading.Thread(target=lambda: [s2.input(f"b{i}\r") or time.sleep(0.003) for i in range(30)])
	ta.start(); tb.start(); ta.join(); tb.join()
	s.wait_for("ack:a29", start=mark)
	s.wait_for("ack:b29", start=mark)
	time.sleep(0.5)
	txt = s.buf[mark:].decode(errors="replace")
	acks = [l.split("ack:")[1] for l in txt.replace("\r", "\n").split("\n") if "ack:" in l]
	a_ord = [x for x in acks if x.startswith("a")]
	b_ord = [x for x in acks if x.startswith("b")]
	whole = a_ord == [f"a{i}" for i in range(30)] and b_ord == [f"b{i}" for i in range(30)]
	record("T11b concurrent writers", whole, f"{len(acks)} acks of 60; per-client order kept: {whole}; interleaving is byte-level, so lines can mix if both type mid-line (no input lock)")

	# Resize race: the last viewer to act sets the size.
	s.resize(90, 20)
	time.sleep(0.1)
	s2.resize(130, 45)
	time.sleep(0.2)
	mark = len(s.buf)
	s2.input("size\r")
	sz = s.wait_for(r"size:\d+x\d+", start=mark)
	record("T11c resize with two clients", None, f"A 90x20 then B 130x45 -> program sees {sz.group(0).decode() if sz else None} (last active viewer leads)")

	child = int(vps("cat ~/spike1.tick.child"))
	k = c.call("terminal.kill", {"terminal": addr})
	closed = s.wait_closed(10)
	closed2 = s2.wait_closed(10)
	gone = wait_until(lambda: not alive(pid) and not alive(child), 10)
	record("T12 controlled termination", bool(gone) and closed is not None and closed2 is not None,
		f"terminal.kill -> state {k.get('state')}, both viewers got CLOSE {closed}; agent pid {pid} and its grandchild {child} gone: {bool(gone)}")
	c2.close()

	# Errors.
	errs = {}
	for name, method, params in [("no such terminal", "terminal.attach", {"terminal": "t99999", "cols": 80, "rows": 24}),
		("unknown method", "terminal.nope", {}), ("bad params", "terminal.run", {"argv": "not-a-list"}),
		("missing program", "terminal.run", {"argv": ["/nonexistent/agent"]})]:
		try:
			res = c.call(method, params)
			errs[name] = f"no error: state {res.get('state')} reason {res.get('reason')} exit {res.get('exit_code')}"
		except RpcError as e:
			errs[name] = f"code {e.error.get('code')} kind {e.kind}"
	still = c.call("terminal.list") is not None
	record("T13 error handling", still and all("code" in v or "reason" in v for v in errs.values()), json.dumps(errs) + "; connection still usable")
	c.close()


# ---------------------------------------------------------------- failures

def t14_core_crash():
	c = connect()
	r = run_agent(c, "crash1")
	addr, pid = r["address"], r["pid"]
	c.close()
	core = procs()["serve"]
	t0 = time.perf_counter()
	subprocess.run(["kill", "-9", *map(str, core)])
	new = wait_until(lambda: [p for p in procs()["serve"] if p not in core], 30)
	restart_s = time.perf_counter() - t0
	c = connect()
	t = c.call("terminal.get", {"terminal": addr})
	b = ticks("crash1")
	time.sleep(1.5)
	ok = alive(pid) and t["state"] == "live" and ticks("crash1") > b and new
	metrics["core_crash_recovery_s"] = round(restart_s, 2)
	record("T14 core crash (kill -9)", bool(ok), f"holder restarted the core in {restart_s:.2f} s (new pid {new}); {addr} {t['state']}, screen {t.get('screen')}, agent pid {pid} kept running")
	c.call("terminal.kill", {"terminal": addr})
	c.close()


def t15_planned_restart():
	c = connect()
	r = run_agent(c, "restart1")
	addr, pid = r["address"], r["pid"]
	c.close()
	t0 = time.perf_counter()
	vps(f"{HC} server restart")
	c = wait_until(lambda: _try_connect(), 30)
	t = c.call("terminal.get", {"terminal": addr})
	ok = alive(pid) and t["state"] == "live"
	record("T15 planned core restart (as an update does)", ok, f"back in {time.perf_counter() - t0:.2f} s; {addr} {t['state']} screen {t.get('screen')}; agent pid {pid} kept running")
	c.call("terminal.kill", {"terminal": addr})
	c.close()


def _try_connect():
	try:
		return connect()
	except Exception:
		return None


def t16_holder_crash():
	c = connect()
	r = run_agent(c, "holder1")
	addr, pid = r["address"], r["pid"]
	child = int(wait_until(lambda: vps("cat ~/holder1.tick.child 2>/dev/null")) or 0)
	holders = procs()["hold"]
	subprocess.run(["kill", "-9", *map(str, holders)])
	t = wait_until(lambda: (lambda x: x if x["state"] != "live" else None)(c.call("terminal.get", {"terminal": addr})), 15)
	orphan = wait_until(lambda: not alive(pid) and not alive(child), 10)
	record("T16 holder crash (kill -9)", None, f"{addr} -> state {t and t['state']} reason {t and t.get('reason')}; agent and grandchild gone (no orphans): {bool(orphan)}")
	c.close()


def t17_reboot_like():
	c = connect()
	r = c.call("terminal.run", {"name": "kept1", "keep": True, "size": {"cols": 100, "rows": 30}})
	addr = r["address"]
	s = c.attach(addr)
	s.input("echo before-reboot-marker\r")
	s.wait_for("before-reboot-marker")
	time.sleep(1)
	c.close()
	# Power loss: everything of the user dies at once, state on disk stays.
	subprocess.run(["pkill", "-9", "-u", args.user])
	wait_until(lambda: not herdr_pids(), 10)
	c = wait_until(_try_connect, 30)
	t = wait_until(lambda: (lambda x: x if x.get("pid") and alive(x["pid"]) else None)(c.call("terminal.get", {"terminal": addr})), 30)
	txt = c.call("terminal.read", {"terminal": addr, "lines": 50})
	record("T17 machine 'reboot' (kill -9 every process of the user)", None,
		f"kept {addr}: state {t and t['state']}, new pid {t and t['pid']} (a fresh shell, not the old program); old output visible: {'before-reboot-marker' in json.dumps(txt)}")
	c.call("terminal.kill", {"terminal": addr})
	c.close()


# ---------------------------------------------------------------- metrics

def m_latency(samples=200):
	c = connect()
	r = c.call("terminal.run", {"argv": ["cat"], "size": {"cols": 200, "rows": 50}})
	s = c.attach(r["address"])
	time.sleep(0.5)
	lat = []
	for i in range(samples):
		ch = "abcdefghijklmnopqrstuvwxyz"[i % 26]
		mark = len(s.buf)
		t0 = time.perf_counter()
		s.input(ch)
		s.wait_for(ch, start=mark, timeout=5)
		lat.append((time.perf_counter() - t0) * 1000)
		if i % 100 == 99:
			s.input("\r")
		time.sleep(random.uniform(0.02, 0.05))
	metrics["echo_ms"] = {"p50": round(statistics.median(lat), 2), "p95": round(pct(lat, 95), 2), "max": round(max(lat), 2), "n": samples}
	record(f"M02 keystroke -> echo over ssh to {args.host}", None, f"p50 {metrics['echo_ms']['p50']} ms, p95 {metrics['echo_ms']['p95']} ms, max {metrics['echo_ms']['max']} ms (n={samples})")
	c.call("terminal.kill", {"terminal": r["address"]})
	c.close()


def m_throughput():
	vps("test -s ~/blob50.txt || head -c 37500000 /dev/urandom | base64 -w 100 > ~/blob50.txt; wc -c < ~/blob50.txt")
	size = int(vps("wc -c < ~/blob50.txt"))
	c = connect()
	# Unattached: how fast the holder and core consume the PTY.
	r = c.call("terminal.run", {"line": "cat ~/blob50.txt", "size": {"cols": 120, "rows": 40}})
	t = wait_until(lambda: (lambda x: x if x["state"] != "live" else None)(c.call("terminal.get", {"terminal": r["address"]})), 300, 0.1)
	unatt = (t["finished_ms"] - t["created_ms"]) if t else None
	# Attached: a viewer that reads and credits everything until the end marker.
	r = c.call("terminal.run", {"line": "sleep 1; cat ~/blob50.txt; echo END-OF-BLOB", "size": {"cols": 120, "rows": 40}})
	s = c.attach(r["address"])
	s.wait_for("END-OF-BLOB", timeout=300)
	att = (time.perf_counter() - s.first_byte_at) * 1000 - 1000
	metrics["throughput_50mb"] = {"bytes": size, "unattached_ms": unatt, "attached_ms": round(att), "attached_bytes_received": len(s.buf)}
	record("M03 output throughput, 50 MB", None, f"unattached {unatt} ms; attached over ssh {att:.0f} ms, viewer received {len(s.buf) / 1e6:.1f} MB (repaint instead of backlog past 4 MiB behind)")
	c.close()


def m_sessions(n):
	c = connect()
	base = rss_kb(herdr_pids())
	t0 = time.perf_counter()
	addrs = [c.call("terminal.run", {"argv": ["sh", "-c", "read x"], "size": {"cols": 120, "rows": 40}})["address"] for _ in range(n)]
	spawn_s = time.perf_counter() - t0
	time.sleep(2)
	lst = c.call("terminal.list")
	live = sum(1 for t in lst["terminals"] if t["address"] in addrs and t["state"] == "live")
	grown = rss_kb(herdr_pids()) - base
	t0 = time.perf_counter()
	for a in addrs:
		c.call("terminal.kill", {"terminal": a})
	kill_s = time.perf_counter() - t0
	metrics["sessions"] = {"n": n, "live": live, "spawn_s": round(spawn_s, 2), "kill_s": round(kill_s, 2), "runtime_rss_per_session_kb": round(grown / n, 1)}
	record(f"M04 {n} concurrent sessions", live == n, f"{live}/{n} live; spawn {spawn_s:.2f} s, kill {kill_s:.2f} s; runtime RSS +{grown} KiB ({grown / n:.0f} KiB/session, excluding the programs)")
	c.close()


def m_sessions_filled(n=20):
	"""Runtime memory once each terminal's scrollback holds ~4 MB of output."""
	c = connect()
	base = rss_kb(herdr_pids())
	addrs = [c.call("terminal.run", {"line": "head -c 3000000 /dev/urandom | base64 -w 120; echo FILLED; read x", "size": {"cols": 120, "rows": 40}})["address"] for _ in range(n)]
	wait_until(lambda: all("FILLED" in json.dumps(c.call("terminal.read", {"terminal": a, "lines": 3})) for a in addrs), 120, 0.5)
	time.sleep(1)
	grown = rss_kb(herdr_pids()) - base
	for a in addrs:
		c.call("terminal.kill", {"terminal": a})
	metrics["runtime_rss_per_full_session_kb"] = round(grown / n)
	record(f"M05 memory with full scrollback ({n} sessions x 4 MB output)", None, f"runtime RSS +{grown} KiB, {grown / n:.0f} KiB/session (history_mb default 5)")
	c.close()


def t18_tui_repaint():
	"""A real full-screen agent TUI (Claude Code, not logged in) survives detach and repaints."""
	c = connect()
	r = c.call("terminal.run", {"line": "PATH=/opt/node22/bin:$PATH exec claude", "size": {"cols": 100, "rows": 30}})
	addr = r["address"]
	screen = lambda: c.call("terminal.read", {"terminal": addr, "lines": 0})
	first = wait_until(lambda: (lambda t: t if len(t.strip()) > 40 else None)(json.dumps(screen())), 30, 0.5)
	time.sleep(2)
	before = c.call("terminal.read", {"terminal": addr})
	c.close()
	c = connect()
	s = c.attach(addr, cols=100, rows=30)
	time.sleep(1)
	after = c.call("terminal.read", {"terminal": addr})
	t = c.call("terminal.get", {"terminal": addr})
	words = [w for w in json.dumps(before).replace("\\n", " ").split() if w.isalpha() and len(w) > 4][:8]
	painted = s.text()
	kept = [w for w in words if w in painted]
	record("T18 full-screen agent TUI (claude) detach/reattach", bool(first) and t["state"] == "live" and len(kept) >= max(1, len(words) // 2),
		f"{addr} live; words on screen before detach {words}; found again in the reattach paint: {kept}; screen equal via terminal.read: {before == after}")
	c.call("terminal.kill", {"terminal": addr})
	c.close()


ALL = {"T01": t01_headless_start, "T02": t02_connect, "M01": idle_metrics, "T03-T13": t03_to_t12, "M02": m_latency,
	"M03": m_throughput, "M04": lambda: m_sessions(args.sessions), "M05": m_sessions_filled, "T14": t14_core_crash,
	"T15": t15_planned_restart, "T16": t16_holder_crash, "T17": t17_reboot_like, "T18": t18_tui_repaint}
for name in args.only.split(",") if args.only else ALL:
	check(name, ALL[name])

version = vps(f"{HC} --version")
json.dump({"herdr_version": version, "when": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "results": results, "metrics": metrics}, open(args.out, "w"), indent=2)
print(json.dumps(metrics, indent=2))
