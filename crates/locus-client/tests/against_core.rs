//! The phone's client against a real service core, in-process: the pairing a
//! desk allows, sign-in with the keys it stored, calls inside the session, and
//! the refusals (F52).

use std::time::Duration;

mod common;

use common::{key, pair, request, start};
use locus_client::locus_wire::codec::{JSON, MAX_FROM_PHONE, MAX_NAME};
use locus_client::{connect, redeem, Error, Refused};
use serde_json::json;

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_pairs_signs_in_with_its_key_and_calls_the_host() {
	let mut host = start().await;
	let (paired, mut first) = pair(&mut host).await;
	let r = request(&mut first, 1, "device.self", json!({})).await;
	assert_eq!(r["result"]["name"], "Pixel 9", "{r}");
	drop(first);

	let (mut conn, ready) = connect(&paired, &key(7)).await.expect("signs in");
	assert_eq!(ready["device"]["id"], paired.device_id.as_str());
	let r = request(&mut conn, 2, "terminal.list", json!({})).await;
	assert!(r["result"].is_array(), "{r}");
	// Unknown to a phone's allowlist: refused inside the session, not closed.
	let r = request(&mut conn, 3, "vault.list", json!({})).await;
	assert_eq!(r["error"]["kind"], "NotFound", "{r}");
}

#[tokio::test(flavor = "multi_thread")]
async fn what_the_host_would_refuse_is_refused_before_it_is_sent() {
	let mut host = start().await;
	let (o, _) = host.offer().await;
	let long = "x".repeat(MAX_NAME + 1);
	let r = redeem(&o, &long, &key(7), &key(8)).await;
	assert!(matches!(r, Err(Error::Invalid(_))), "{:?}", r.err());

	let (_, conn) = pair(&mut host).await;
	let r = conn.sender().send(vec![JSON; MAX_FROM_PHONE + 1]).await;
	assert!(matches!(r, Err(Error::Invalid(_))), "{r:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_session_outlives_the_hosts_silence_limit() {
	let mut host = start().await;
	let (paired, first) = pair(&mut host).await;
	drop(first);
	let (mut conn, _) = connect(&paired, &key(7)).await.unwrap();
	// The host closes a phone after 20 s without a message; the client pings.
	tokio::time::sleep(Duration::from_secs(23)).await;
	let r = request(&mut conn, 1, "device.self", json!({})).await;
	assert_eq!(r["type"], "response", "{r}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_wrong_key_a_revoked_phone_and_a_denied_code_are_told_apart() {
	let mut host = start().await;
	let (paired, first) = pair(&mut host).await;
	drop(first);

	let err = connect(&paired, &key(9)).await.err().expect("another key is refused");
	assert!(matches!(err, Error::Refused(Refused::BadProof)), "{err:?}");

	host.call("phone.revoke", json!({"deviceId": paired.device_id})).await;
	let err = connect(&paired, &key(7)).await.err().expect("revoked");
	assert!(matches!(err, Error::Refused(Refused::PairAgain)), "{err:?}");

	let (offer, offer_id) = host.offer().await;
	let o = offer.clone();
	let phone = tokio::spawn(async move { redeem(&o, "Other", &key(5), &key(6)).await });
	host.pair_request().await;
	host.call("phone.allow", json!({"offerId": offer_id, "allow": false})).await;
	let err = phone.await.unwrap().err().expect("denied");
	assert!(matches!(err, Error::Refused(Refused::Denied)), "{err:?}");

	// A host key that is not the one the code names: the host cannot read the
	// handshake and refuses it.
	let mut wrong = paired.clone();
	wrong.host_key = [1; 32];
	let err = connect(&wrong, &key(7)).await.err().expect("wrong host");
	assert!(matches!(err, Error::Refused(Refused::BadProof)), "{err:?}");
}

/// Whether the session shows `text` within 5 s: in a terminal's output, or,
/// for `{name`, in a JSON message.
async fn wait_for(conn: &mut locus_client::Conn, text: &str) -> bool {
	let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
	let mut seen = Vec::new();
	while let Ok(Some(Ok(m))) = tokio::time::timeout_at(deadline, conn.recv()).await {
		if m[0] == 1 {
			seen.extend_from_slice(&m[3..]);
			if String::from_utf8_lossy(&seen).contains(text) {
				return true;
			}
		} else if m[0] == JSON && text.starts_with('{') {
			let v: serde_json::Value = serde_json::from_slice(&m[1..]).unwrap();
			if v.to_string().contains(&text[1..]) {
				return true;
			}
		}
	}
	false
}

fn input(slot: u16, text: &str) -> Vec<u8> {
	let mut f = vec![2];
	f.extend_from_slice(&slot.to_be_bytes());
	f.extend_from_slice(text.as_bytes());
	f
}

async fn open_lease(conn: &mut locus_client::Conn, id: u64, use_seed: u8) -> serde_json::Value {
	use base64::Engine;
	let b64 = base64::engine::general_purpose::STANDARD;
	let c = request(conn, id, "lease.challenge", json!({})).await;
	let nonce = b64.decode(c["result"]["nonce"].as_str().unwrap()).unwrap();
	let sig = conn.proofs().lease(&key(use_seed), &nonce).await.unwrap();
	request(conn, id + 1, "lease.open", json!({ "sig": b64.encode(sig) })).await
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_types_only_under_a_lease_its_use_key_signed() {
	let mut host = start().await;
	let (paired, mut conn) = pair(&mut host).await;
	let id = desk_shell(&mut host).await;
	let slot = attach(&mut conn, 1, &id).await;

	// No lease: dropped, and the phone is told.
	conn.sender().send(input(slot, "echo n''o-lease\r")).await.unwrap();
	assert!(wait_for(&mut conn, "{leaseEnded").await, "told the lease ended");
	assert!(!wait_for(&mut conn, "no-lease").await, "and the shell never got it");

	// The connection key cannot open it, nor a signature from another session.
	let wrong = open_lease(&mut conn, 10, 7).await;
	assert_eq!(wrong["error"]["kind"], "Unauthenticated", "{wrong}");
	let reused = request(&mut conn, 12, "lease.open", json!({"sig": "AAAA"})).await;
	assert_eq!(reused["error"]["kind"], "InvalidInput", "no challenge left: {reused}");

	let opened = open_lease(&mut conn, 20, 8).await;
	assert_eq!(opened["result"], json!({"idleMs": 600_000, "capMs": 3_600_000}), "{opened}");
	conn.sender().send(input(slot, "echo l''eased\r")).await.unwrap();
	assert!(wait_for(&mut conn, "leased").await, "the shell ran what the phone typed");

	// A reconnect within a minute keeps the lease.
	drop(conn);
	let (mut conn, _) = connect(&paired, &key(7)).await.unwrap();
	let slot = attach(&mut conn, 30, &id).await;
	conn.sender().send(input(slot, "echo a''gain\r")).await.unwrap();
	assert!(wait_for(&mut conn, "again").await, "the lease outlived the reconnect");

	// New scopes, even the same ones, end it with the connection.
	let scopes = json!(["read", "answer", "input", "lifecycle", "device-self"]);
	host.call("phone.setScopes", json!({"deviceId": paired.device_id, "scopes": scopes})).await;
	let (mut conn, _) = connect(&paired, &key(7)).await.unwrap();
	let slot = attach(&mut conn, 40, &id).await;
	conn.sender().send(input(slot, "echo s''copes\r")).await.unwrap();
	assert!(wait_for(&mut conn, "{leaseEnded").await, "a scope change ended the lease");
}

/// A shell the desk starts, for a phone to attach.
async fn desk_shell(host: &mut common::Host) -> String {
	let r = host
		.call(
			"shell.spawn",
			json!({"clientKey":"shell:t","projectId":"p","cwd":"","cols":80,"rows":24}),
		)
		.await;
	r["id"].as_str().unwrap().to_string()
}

async fn attach(conn: &mut locus_client::Conn, id: u64, terminal: &str) -> u16 {
	let a = request(conn, id, "terminal.attach", json!({ "terminalId": terminal })).await;
	a["result"]["slot"].as_u64().unwrap_or_else(|| panic!("{a}")) as u16
}

/// Whether the desk's own view of its events mentions `text` (it is told when
/// a phone types).
async fn host_saw(host: &mut common::Host, text: &str) -> bool {
	use futures_util::StreamExt;
	let deadline = tokio::time::Instant::now() + Duration::from_millis(300);
	while let Ok(Some(Ok(m))) = tokio::time::timeout_at(deadline, host.desk.next()).await {
		if m.to_text().is_ok_and(|t| t.contains(text)) {
			return true;
		}
	}
	false
}

#[tokio::test(flavor = "multi_thread")]
async fn the_desk_is_told_which_phone_types() {
	let mut host = start().await;
	let (_, mut conn) = pair(&mut host).await;
	let id = desk_shell(&mut host).await;
	let slot = attach(&mut conn, 1, &id).await;
	open_lease(&mut conn, 2, 8).await;
	conn.sender().send(input(slot, "x")).await.unwrap();
	assert!(host_saw(&mut host, "phoneTyping").await, "the desk heard of the typing");
}

/// `confirm.prepare`, then `confirm.run` signed with the key of `use_seed`.
async fn confirm(
	conn: &mut locus_client::Conn,
	id: u64,
	method: &str,
	params: serde_json::Value,
	use_seed: u8,
) -> serde_json::Value {
	use base64::Engine;
	let b64 = base64::engine::general_purpose::STANDARD;
	let p = request(conn, id, "confirm.prepare", json!({"method": method, "params": params})).await;
	let nonce = b64.decode(p["result"]["nonce"].as_str().unwrap_or_else(|| panic!("{p}"))).unwrap();
	let summary = p["result"]["summary"].as_str().unwrap().to_string();
	let sig = conn.proofs().confirm(&key(use_seed), &nonce, &summary).await.unwrap();
	let run = json!({ "nonce": p["result"]["nonce"], "sig": b64.encode(sig) });
	request(conn, id + 1, "confirm.run", run).await
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_ends_a_shell_with_a_confirmation_its_use_key_signed() {
	let mut host = start().await;
	let (_, mut conn) = pair(&mut host).await;
	let id = desk_shell(&mut host).await;
	let wrong = confirm(&mut conn, 1, "terminal.kill", json!({ "id": id }), 7).await;
	assert_eq!(wrong["error"]["kind"], "Unauthenticated", "the connection key: {wrong}");
	let done = confirm(&mut conn, 3, "terminal.kill", json!({ "id": id }), 8).await;
	assert_eq!(done["type"], "response", "{done}");
	for n in 0..50 {
		let list = request(&mut conn, 10 + n, "terminal.list", json!({})).await;
		if !list["result"].as_array().unwrap().iter().any(|t| t["id"] == id.as_str()) {
			return;
		}
		tokio::time::sleep(Duration::from_millis(100)).await;
	}
	panic!("the shell was not ended");
}
