//! How Locus behaves under load against a real service core, in-process (F52):
//! sign-in and call latency, a burst over the per-device limit, a terminal
//! flooding output to phones, and a phone that reads too slowly.
//!
//! Ignored by default: they print measurements. Run them optimised, as users
//! run the core: `cargo test --release -p locus-client --test performance --
//! --ignored --nocapture --test-threads 1`. Unoptimised, the cipher alone
//! falls behind a flood and the host drops even a fast phone. The bounds are
//! loose, to catch a regression by an order of magnitude, not to benchmark.

mod common;

use std::time::{Duration, Instant};

use common::{key, pair, pair_as, request, start, Host};
use futures_util::SinkExt;
use locus_client::locus_wire::codec::JSON;
use locus_client::{connect, Conn};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message;

const OUTPUT: u8 = 1;
const INPUT: u8 = 2;
/// What the flood prints, in bytes.
const FLOOD: usize = 20 << 20;

fn percentile(sorted: &[Duration], p: f64) -> Duration {
	sorted[((sorted.len() - 1) as f64 * p).round() as usize]
}

fn rss_kib() -> u64 {
	std::fs::read_to_string("/proc/self/status")
		.ok()
		.and_then(|s| {
			s.lines()
				.find(|l| l.starts_with("VmRSS:"))
				.and_then(|l| l.split_whitespace().nth(1)?.parse().ok())
		})
		.unwrap_or(0)
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "measurement; run with --ignored --nocapture"]
async fn sign_in_and_call_latency() {
	let mut host = start().await;
	let (paired, first) = pair(&mut host).await;
	drop(first);

	let mut sign_in = Vec::new();
	for _ in 0..20 {
		let t = Instant::now();
		let (conn, _) = connect(&paired, &key(7)).await.expect("signs in");
		sign_in.push(t.elapsed());
		drop(conn);
	}
	sign_in.sort();
	println!("sign-in x20: p50 {:?}, max {:?}", percentile(&sign_in, 0.5), sign_in.last().unwrap());

	let (mut conn, _) = connect(&paired, &key(7)).await.unwrap();
	let mut calls = Vec::new();
	// Under the 20-a-second limit, so every call is answered, not refused.
	for id in 0..100 {
		let t = Instant::now();
		let r = request(&mut conn, id, "device.self", json!({})).await;
		calls.push(t.elapsed());
		assert_eq!(r["type"], "response", "{r}");
		tokio::time::sleep(Duration::from_millis(55)).await;
	}
	calls.sort();
	println!(
		"device.self x100: p50 {:?}, p95 {:?}, p99 {:?}",
		percentile(&calls, 0.5),
		percentile(&calls, 0.95),
		percentile(&calls, 0.99)
	);
	assert!(percentile(&sign_in, 0.5) < Duration::from_secs(1));
	assert!(percentile(&calls, 0.99) < Duration::from_millis(500));
}

/// Sends `n` requests at once and counts the answers and the refusals.
async fn burst(conn: &mut Conn, n: u64) -> (usize, usize) {
	let sender = conn.sender();
	for id in 0..n {
		let msg = json!({"type":"request","requestId":id,"method":"device.self","params":{}});
		let mut bytes = vec![JSON];
		bytes.extend_from_slice(msg.to_string().as_bytes());
		sender.send(bytes).await.unwrap();
	}
	let (mut ok, mut refused) = (0, 0);
	while ok + refused < n as usize {
		let m = tokio::time::timeout(Duration::from_secs(10), conn.recv())
			.await
			.expect("every request answered in time")
			.expect("connection open")
			.expect("no error");
		if m[0] != JSON {
			continue;
		}
		let v: Value = serde_json::from_slice(&m[1..]).unwrap();
		match v["type"].as_str() {
			Some("response") => ok += 1,
			Some("rpc_error") => refused += 1,
			_ => {}
		}
	}
	(ok, refused)
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "measurement; run with --ignored --nocapture"]
async fn a_burst_over_the_limit_is_refused_and_the_session_lives() {
	let mut host = start().await;
	let (_, mut conn) = pair(&mut host).await;
	let t = Instant::now();
	let (ok, refused) = burst(&mut conn, 200).await;
	println!("burst of 200: {ok} answered, {refused} refused, in {:?}", t.elapsed());
	// At most 16 running and bursts of 40 per device (F52); the rest are
	// refused, not queued.
	assert!((16..=60).contains(&ok), "{ok} answered");
	assert_eq!(ok + refused, 200);
	tokio::time::sleep(Duration::from_secs(2)).await;
	let r = request(&mut conn, 1000, "device.self", json!({})).await;
	assert_eq!(r["type"], "response", "the session still answers: {r}");
}

/// A shell the desk starts and types into; its id and the desk's slot.
async fn shell(host: &mut Host) -> (String, u16) {
	let r = host
		.call(
			"shell.spawn",
			json!({"clientKey":"shell:perf","projectId":"perf","cwd":"","cols":120,"rows":40}),
		)
		.await;
	(r["id"].as_str().unwrap().to_string(), r["slot"].as_u64().unwrap() as u16)
}

/// Has the desk type `line` into its shell, then stop reading its output, so
/// the phones alone are measured.
async fn type_and_leave(host: &mut Host, slot: u16, line: &str) {
	let mut frame = vec![INPUT];
	frame.extend_from_slice(&slot.to_be_bytes());
	frame.extend_from_slice(line.as_bytes());
	host.desk.send(Message::Binary(frame.into())).await.unwrap();
	host.call("terminal.detach", json!({ "slot": slot })).await;
}

/// The flood: `FLOOD` bytes, then a marker the echoed command line cannot
/// contain.
fn flood_line() -> String {
	format!("head -c {FLOOD} /dev/zero | tr '\\0' 'x'; echo; echo __E''ND__\r")
}

/// Reads a phone's output frames until the marker; bytes and time taken, or
/// `None` when the host closed it first. `pause` slows the reader per frame.
async fn drain(conn: &mut Conn, pause: Duration) -> Option<(usize, Duration)> {
	let t = Instant::now();
	let mut bytes = 0;
	let mut tail = Vec::new();
	loop {
		let m = match tokio::time::timeout(Duration::from_secs(60), conn.recv()).await {
			Ok(Some(Ok(m))) => m,
			Ok(_) => return None,
			Err(_) => panic!("no output for 60 s after {bytes} bytes"),
		};
		if m[0] != OUTPUT {
			continue;
		}
		bytes += m.len() - 3;
		tail.extend_from_slice(&m[3..]);
		if tail.windows(7).any(|w| w == b"__END__") {
			return Some((bytes, t.elapsed()));
		}
		let keep = tail.len().saturating_sub(8);
		tail.drain(..keep);
		if !pause.is_zero() {
			tokio::time::sleep(pause).await;
		}
	}
}

async fn attach(conn: &mut Conn, id: &str) {
	let r = request(conn, 7, "terminal.attach", json!({"terminalId": id})).await;
	assert_eq!(r["type"], "response", "{r}");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "measurement; run with --ignored --nocapture"]
async fn a_flooding_terminal_reaches_several_phones() {
	let mut host = start().await;
	let mut phones = Vec::new();
	for i in 0..4u8 {
		phones.push(pair_as(&mut host, &format!("Phone {i}"), 10 + 2 * i).await.1);
	}
	let (id, slot) = shell(&mut host).await;
	for conn in &mut phones {
		attach(conn, &id).await;
	}
	let before = rss_kib();
	type_and_leave(&mut host, slot, &flood_line()).await;
	let runs = phones
		.into_iter()
		.map(|mut c| tokio::spawn(async move { drain(&mut c, Duration::ZERO).await }));
	let mut slowest = Duration::ZERO;
	for run in runs {
		let (bytes, took) = run.await.unwrap().expect("a reading phone is kept");
		assert!(bytes >= FLOOD, "{bytes} bytes");
		slowest = slowest.max(took);
	}
	let mib = FLOOD as f64 / (1 << 20) as f64;
	println!(
		"{mib} MiB to 4 phones: {:?}, {:.1} MiB/s each; RSS {} -> {} MiB",
		slowest,
		mib / slowest.as_secs_f64(),
		before / 1024,
		rss_kib() / 1024
	);
	assert!(slowest < Duration::from_secs(60));
}

/// A TCP proxy to `port` that carries at most `rate` bytes a second towards
/// the phone: a phone on a slow network. Its port.
async fn slow_link(port: u16, rate: usize) -> u16 {
	use tokio::io::{AsyncReadExt, AsyncWriteExt};
	let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
	let local = listener.local_addr().unwrap().port();
	tokio::spawn(async move {
		while let Ok((phone, _)) = listener.accept().await {
			let host = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
			let (mut pr, mut pw) = phone.into_split();
			let (mut hr, mut hw) = host.into_split();
			tokio::spawn(async move { tokio::io::copy(&mut pr, &mut hw).await });
			tokio::spawn(async move {
				// 10 ms slices of `rate / 100` bytes each.
				let mut buf = vec![0u8; (rate / 100).max(1)];
				loop {
					let n = match hr.read(&mut buf).await {
						Ok(0) | Err(_) => break,
						Ok(n) => n,
					};
					if pw.write_all(&buf[..n]).await.is_err() {
						break;
					}
					tokio::time::sleep(Duration::from_millis(10)).await;
				}
			});
		}
	});
	local
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "measurement; run with --ignored --nocapture"]
async fn a_phone_on_a_slow_network_during_a_flood() {
	let mut host = start().await;
	let (paired, first) = pair(&mut host).await;
	drop(first);
	let port: u16 =
		paired.endpoints[0].rsplit(':').next().unwrap().split('/').next().unwrap().parse().unwrap();
	let mut slow = paired.clone();
	slow.endpoints = vec![format!("ws://127.0.0.1:{}/locus/1", slow_link(port, 1 << 20).await)];
	let (mut conn, _) = connect(&slow, &key(7)).await.expect("signs in through the slow link");
	let (id, slot) = shell(&mut host).await;
	attach(&mut conn, &id).await;
	let before = rss_kib();
	type_and_leave(&mut host, slot, &flood_line()).await;
	let t = Instant::now();
	let outcome = drain(&mut conn, Duration::ZERO).await;
	let peak = rss_kib();
	match outcome {
		Some((bytes, took)) => println!("slow network: kept, {bytes} bytes in {took:?}"),
		None => println!("slow network: closed by the host after {:?}", t.elapsed()),
	}
	println!("RSS {} -> {} MiB", before / 1024, peak / 1024);
	assert!(peak.saturating_sub(before) < 200 * 1024, "RSS grew {} MiB", (peak - before) / 1024);
	// It signs in again afterwards.
	let (mut conn, _) = connect(&slow, &key(7)).await.expect("signs in again");
	let r = request(&mut conn, 1, "device.self", json!({})).await;
	assert_eq!(r["type"], "response", "{r}");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "measurement; run with --ignored --nocapture"]
async fn baseline_the_same_flood_to_the_desk() {
	use futures_util::StreamExt;
	let mut host = start().await;
	let (_, slot) = shell(&mut host).await;
	let mut frame = vec![INPUT];
	frame.extend_from_slice(&slot.to_be_bytes());
	frame.extend_from_slice(flood_line().as_bytes());
	host.desk.send(Message::Binary(frame.into())).await.unwrap();
	let t = Instant::now();
	let (mut bytes, mut tail) = (0, Vec::new());
	loop {
		let m = match tokio::time::timeout(Duration::from_secs(60), host.desk.next()).await {
			Ok(Some(Ok(Message::Binary(b)))) => b,
			Ok(Some(Ok(_))) => continue,
			other => panic!("desk closed after {bytes} bytes: {other:?}"),
		};
		if m[0] != OUTPUT {
			continue;
		}
		bytes += m.len() - 3;
		tail.extend_from_slice(&m[3..]);
		if tail.windows(7).any(|w| w == b"__END__") {
			break;
		}
		let keep = tail.len().saturating_sub(8);
		tail.drain(..keep);
	}
	println!("desk: {bytes} bytes in {:?}", t.elapsed());
}
