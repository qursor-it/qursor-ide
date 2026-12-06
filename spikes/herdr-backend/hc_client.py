"""Minimal client for herdr-core's framed protocol (generation 1).

Wire (herdr-core `wire.rs`): after a JSON line `hello {framed:true}` and its reply
line, every byte is a frame `[channel u32 LE][kind u8][len u32 LE][payload]`.
Channel 0 carries JSON-RPC; `terminal.attach` and `events.subscribe` return a
channel for their stream. The transport is any byte pipe to `herdr-core connect`:
locally, or `ssh -T host herdr-core connect` for a remote machine.

This is the shape a Rust `HerdrBackend` in qursor-core would have; ~150 lines.
"""
import itertools
import json
import queue
import re
import struct
import subprocess
import threading
import time

DATA, CREDIT, CLOSE, RESIZE = 0, 1, 2, 3
HEADER = struct.Struct("<IBI")


class RpcError(Exception):
	def __init__(self, method, error):
		super().__init__(f"{method}: {error}")
		self.error = error

	@property
	def kind(self):
		return (self.error.get("data") or {}).get("kind")


class Stream:
	"""One attach (or subscription) channel: collects bytes, credits them back."""

	def __init__(self, core, channel):
		self.core, self.channel = core, channel
		self.buf = bytearray()
		self.cond = threading.Condition()
		self.closed = None
		self.first_byte_at = None

	def _push(self, kind, payload):
		with self.cond:
			if kind == DATA:
				if self.first_byte_at is None:
					self.first_byte_at = time.perf_counter()
				self.buf += payload
				self.core.send(self.channel, CREDIT, struct.pack("<I", len(payload)))
			elif kind == CLOSE:
				self.closed = json.loads(payload) if payload else {}
			self.cond.notify_all()

	def text(self):
		with self.cond:
			return self.buf.decode("utf-8", "replace")

	def wait_for(self, pattern, timeout=10.0, start=0):
		"""Waits until `pattern` appears at or after byte `start`; returns the match."""
		rx = re.compile(pattern.encode() if isinstance(pattern, str) else pattern)
		deadline = time.monotonic() + timeout
		with self.cond:
			while True:
				m = rx.search(self.buf, start)
				if m:
					return m
				if self.closed is not None:
					return None
				left = deadline - time.monotonic()
				if left <= 0:
					raise TimeoutError(f"no {pattern!r} on channel {self.channel}")
				self.cond.wait(left)

	def wait_closed(self, timeout=10.0):
		with self.cond:
			self.cond.wait_for(lambda: self.closed is not None, timeout)
			return self.closed

	def input(self, data):
		self.core.send(self.channel, DATA, data.encode() if isinstance(data, str) else data)

	def resize(self, cols, rows):
		self.core.send(self.channel, RESIZE, struct.pack("<HH", cols, rows))

	def detach(self):
		self.core.send(self.channel, CLOSE, b"")


class Core:
	def __init__(self, argv, env=None):
		t0 = time.perf_counter()
		self.proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, bufsize=0)
		self.proc.stdin.write(b'{"jsonrpc":"2.0","id":0,"method":"hello","params":{"framed":true}}\n')
		line = self._readline()
		reply = json.loads(line)
		if "error" in reply:
			raise RpcError("hello", reply["error"])
		self.hello = reply["result"]
		self.hello_ms = (time.perf_counter() - t0) * 1000
		self.ids = itertools.count(1)
		self.replies, self.streams, self.early = {}, {}, {}
		self.lock, self.wlock = threading.Lock(), threading.Lock()
		self.lost = threading.Event()
		threading.Thread(target=self._reader, daemon=True).start()

	def _readline(self):
		out = bytearray()
		while not out.endswith(b"\n"):
			b = self.proc.stdout.read(1)
			if not b:
				raise ConnectionError("core closed before hello: " + self.proc.stderr.read().decode(errors="replace"))
			out += b
		return out

	def _read_exact(self, n):
		out = bytearray()
		while len(out) < n:
			b = self.proc.stdout.read(n - len(out))
			if not b:
				return None
			out += b
		return bytes(out)

	def _reader(self):
		while True:
			h = self._read_exact(HEADER.size)
			if h is None:
				break
			channel, kind, n = HEADER.unpack(h)
			payload = self._read_exact(n) if n else b""
			if payload is None:
				break
			if channel == 0:
				msg = json.loads(payload)
				q = self.replies.pop(msg.get("id"), None)
				if q:
					q.put(msg)
				continue
			with self.lock:
				s = self.streams.get(channel)
				if s is None:
					self.early.setdefault(channel, []).append((kind, payload))
					continue
			s._push(kind, payload)
		self.lost.set()
		for q in list(self.replies.values()):
			q.put({"error": {"message": "lost the core"}})
		for s in list(self.streams.values()):
			with s.cond:
				s.closed = s.closed or {"reason": "lost"}
				s.cond.notify_all()

	def send(self, channel, kind, payload):
		with self.wlock:
			try:
				self.proc.stdin.write(HEADER.pack(channel, kind, len(payload)) + payload)
			except (BrokenPipeError, ValueError):
				pass

	def call(self, method, params=None, timeout=15.0):
		i = next(self.ids)
		q = queue.Queue()
		self.replies[i] = q
		self.send(0, DATA, json.dumps({"jsonrpc": "2.0", "id": i, "method": method, "params": params or {}}).encode())
		try:
			msg = q.get(timeout=timeout)
		except queue.Empty:
			self.replies.pop(i, None)
			raise TimeoutError(f"{method}: no reply")
		if "error" in msg:
			raise RpcError(method, msg["error"])
		return msg["result"]

	def _stream(self, result):
		s = Stream(self, result["channel"])
		with self.lock:
			self.streams[s.channel] = s
			early = self.early.pop(s.channel, [])
		for kind, payload in early:
			s._push(kind, payload)
		return s

	def attach(self, terminal, cols=100, rows=30, history=200, observe=False):
		r = self.call("terminal.attach", {"terminal": terminal, "cols": cols, "rows": rows, "history": history, "observe": observe})
		return self._stream(r)

	def subscribe(self, **filters):
		r = self.call("events.subscribe", filters)
		s = self._stream(r)
		self.send(s.channel, CREDIT, struct.pack("<I", 1 << 20))
		return s, r

	def close(self):
		try:
			self.proc.stdin.close()
		except OSError:
			pass
		self.proc.terminate()
		self.proc.wait(5)
