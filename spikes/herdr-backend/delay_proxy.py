#!/usr/bin/env python3
"""TCP proxy that holds every chunk `--delay-ms` in each direction (RTT = 2x).

Stands in for `tc netem`, which the spike's kernel lacks:
    python3 -I delay_proxy.py --listen 2223 --to 127.0.0.1:2222 --delay-ms 15
"""
import argparse
import asyncio

A = argparse.ArgumentParser()
A.add_argument("--listen", type=int, required=True)
A.add_argument("--to", required=True)
A.add_argument("--delay-ms", type=float, default=15)
args = A.parse_args()
HOST, PORT = args.to.rsplit(":", 1)


async def pipe(reader, writer):
	loop = asyncio.get_running_loop()
	q = asyncio.Queue()

	async def pump():
		while True:
			due, data = await q.get()
			if data is None:
				break
			await asyncio.sleep(max(0, due - loop.time()))
			writer.write(data)
			await writer.drain()
		writer.close()

	task = asyncio.create_task(pump())
	while data := await reader.read(65536):
		q.put_nowait((loop.time() + args.delay_ms / 1000, data))
	q.put_nowait((0, None))
	await task


async def handle(r1, w1):
	r2, w2 = await asyncio.open_connection(HOST, int(PORT))
	await asyncio.gather(pipe(r1, w2), pipe(r2, w1), return_exceptions=True)


async def main():
	server = await asyncio.start_server(handle, "127.0.0.1", args.listen)
	async with server:
		await server.serve_forever()


asyncio.run(main())
