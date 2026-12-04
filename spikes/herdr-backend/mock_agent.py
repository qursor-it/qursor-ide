#!/usr/bin/env python3
"""Deterministic stand-in for an agent CLI, run inside a herdr terminal.

- prints `tick N` every 0.5 s and writes N to $TICK_FILE (proves it kept running
  while no client was attached);
- answers each input line with `ack:<line>`; `size` answers `size:<cols>x<rows>`;
- starts a `sleep` grandchild so a kill can be checked for the whole process group
  (qursor issue #12).
"""
import os
import subprocess
import sys
import threading
import time

tick_file = os.environ.get("TICK_FILE", "/tmp/mock-agent.tick")
child = subprocess.Popen(["sleep", "100000"])
with open(tick_file + ".child", "w") as f:
	f.write(str(child.pid))


def ticker():
	n = 0
	while True:
		n += 1
		with open(tick_file, "w") as f:
			f.write(str(n))
		sys.stdout.write(f"tick {n}\r\n")
		sys.stdout.flush()
		time.sleep(0.5)


threading.Thread(target=ticker, daemon=True).start()
sys.stdout.write("mock-agent ready\r\n")
sys.stdout.flush()
for line in sys.stdin:
	line = line.strip()
	if line == "size":
		c, r = os.get_terminal_size(0)
		sys.stdout.write(f"size:{c}x{r}\r\n")
	elif line == "quit":
		break
	else:
		sys.stdout.write(f"ack:{line}\r\n")
	sys.stdout.flush()
