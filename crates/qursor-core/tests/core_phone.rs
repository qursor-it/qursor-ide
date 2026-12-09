//! The phone listener (F52, ADR-0140), against a service core in-process. A
//! test client plays Locus: Noise NK to the host key, then a signed first
//! message.

use std::time::Duration;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use locus_wire::codec::{self, Joiner};
use locus_wire::noise::{self, MAX_MESSAGE};
use locus_wire::p256::ecdsa::SigningKey;
use locus_wire::proof::{self, Purpose};
use locus_wire::scopes::{Scope, Scopes};
use locus_wire::snow::TransportState;
use qursor_core::server::shell::{self, Command};
use qursor_core::server::{self, record, Config, Server, Service};
use qursor_core::services::phones::{self, NewDevice, Role};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

type Ws = WebSocketStream<TcpStream>;

struct Host {
	server: Server,
	dir: tempfile::TempDir,
	desk: Ws,
	host_id: String,
}

async fn start(service: bool) -> Host {
	let dir = tempfile::TempDir::new().unwrap();
	qursor_core::db::Db::open(dir.path()).unwrap();
	let config = Config {
		data_dir: dir.path().to_path_buf(),
		grace: Duration::from_secs(600),
		idle_exit: Duration::from_secs(600),
		parent_pid: None,
		service: service.then_some(Service { port: 0, herdr: None }),
	};
	let server = server::start(config).await.expect("server starts");
	let stream = TcpStream::connect(("127.0.0.1", server.port)).await.unwrap();
	let req = format!("ws://127.0.0.1:{}/", server.port).into_client_request().unwrap();
	let mut desk = tokio_tungstenite::client_async(req, stream).await.unwrap().0;
	let hello = json!({"type":"hello","secret":server.secret,"clientId":"t","clientType":"app",
		"protocolVersion":1,"appVersion":"test","capabilities":[]});
	desk.send(Message::Text(hello.to_string().into())).await.unwrap();
	let info = next_json(&mut desk).await;
	let host_id = info["hostId"].as_str().unwrap().to_string();
	Host { server, dir, desk, host_id }
}

async fn next_json(ws: &mut Ws) -> Value {
	loop {
		match tokio::time::timeout(Duration::from_secs(10), ws.next()).await {
			Ok(Some(Ok(Message::Text(t)))) => return serde_json::from_str(&t).unwrap(),
			Ok(Some(Ok(_))) => continue,
			other => panic!("no JSON frame: {other:?}"),
		}
	}
}

async fn desk(host: &mut Host, method: &str, params: Value) -> Value {
	let msg = json!({"type":"request","requestId":1,"method":method,"params":params});
	host.desk.send(Message::Text(msg.to_string().into())).await.unwrap();
	loop {
		let v = next_json(&mut host.desk).await;
		if v["requestId"] == 1 {
			return v;
		}
	}
}

/// Opens the listener on loopback; returns its port.
async fn listen(host: &mut Host) -> u16 {
	let r = desk(host, "phone.listen", json!({"bind":"127.0.0.1","port":0})).await;
	assert_eq!(r["type"], "response", "{r}");
	assert_eq!(r["result"]["listening"], true);
	r["result"]["port"].as_u64().unwrap() as u16
}

fn host_public(host: &Host) -> [u8; 32] {
	let raw = std::fs::read(host.dir.path().join("core/phone-host.json")).unwrap();
	let v: Value = serde_json::from_slice(&raw).unwrap();
	let hex = v["public"].as_str().unwrap();
	let mut out = [0u8; 32];
	for (i, b) in out.iter_mut().enumerate() {
		*b = u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).unwrap();
	}
	out
}

fn device_key() -> SigningKey {
	SigningKey::from_slice(&[7; 32]).unwrap()
}

fn pair(host: &Host, scopes: Scopes) -> String {
	let db = qursor_core::db::Db::open(host.dir.path()).unwrap();
	let key = proof::public_sec1(&device_key());
	db.with(|c| {
		phones::insert(
			c,
			&NewDevice { name: "Pixel", role: Role::Owner, scopes, conn_key: &key, use_key: &key },
			now(),
		)
	})
	.unwrap()
	.id
}

fn now() -> i64 {
	std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
}

struct Phone {
	ws: Ws,
	t: TransportState,
	j: Joiner,
	hash: Vec<u8>,
}

async fn phone(host: &Host, port: u16) -> Phone {
	let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
	let req = format!("ws://127.0.0.1:{port}/locus/1").into_client_request().unwrap();
	let mut ws = tokio_tungstenite::client_async(req, stream).await.unwrap().0;
	let mut hs = noise::initiator(&host.host_id, &host_public(host)).unwrap();
	let mut buf = vec![0u8; MAX_MESSAGE];
	let n = hs.write_message(&[], &mut buf).unwrap();
	ws.send(Message::Binary(buf[..n].to_vec().into())).await.unwrap();
	let Some(Ok(Message::Binary(m2))) = ws.next().await else {
		panic!("no second handshake message")
	};
	hs.read_message(&m2, &mut buf).unwrap();
	let hash = hs.get_handshake_hash().to_vec();
	Phone { ws, t: hs.into_transport_mode().unwrap(), j: Joiner::new(1 << 20), hash }
}

impl Phone {
	async fn send_json(&mut self, v: Value) {
		for piece in codec::split(&codec::json(&v.to_string())) {
			let mut buf = vec![0u8; piece.len() + 16];
			let n = self.t.write_message(&piece, &mut buf).unwrap();
			self.ws.send(Message::Binary(buf[..n].to_vec().into())).await.unwrap();
		}
	}

	/// The next sealed JSON message, or the close code.
	async fn next(&mut self) -> Result<Value, Option<u16>> {
		loop {
			match tokio::time::timeout(Duration::from_secs(10), self.ws.next()).await.unwrap() {
				Some(Ok(Message::Binary(b))) => {
					let mut piece = vec![0u8; b.len()];
					let n = self.t.read_message(&b, &mut piece).unwrap();
					if let Some(m) = self.j.push(&piece[..n]).unwrap() {
						if m[0] == codec::JSON {
							return Ok(serde_json::from_slice(&m[1..]).unwrap());
						}
					}
				}
				Some(Ok(Message::Close(f))) => return Err(f.map(|f| u16::from(f.code))),
				Some(Ok(_)) => continue,
				_ => return Err(None),
			}
		}
	}

	async fn auth(&mut self, device_id: &str, purpose: Purpose) {
		let sig = proof::sign(&device_key(), purpose, &self.hash, &[]);
		self.send_json(json!({"type":"auth","deviceId":device_id,"sig":B64.encode(sig)})).await;
	}

	async fn request(&mut self, id: u64, method: &str) -> Value {
		self.send_json(json!({"type":"request","requestId":id,"method":method,"params":{}})).await;
		loop {
			let v = self.next().await.expect("connection open");
			if v["requestId"] == id {
				return v;
			}
		}
	}
}

#[tokio::test(flavor = "multi_thread")]
async fn the_desk_cannot_open_the_listener_on_a_public_or_wildcard_address() {
	let mut host = start(true).await;
	let status = desk(&mut host, "phone.status", json!({})).await;
	assert_eq!(status["result"]["listening"], false, "closed until the desk opens it: {status}");
	for bind in ["0.0.0.0", "8.8.8.8", "::"] {
		let r = desk(&mut host, "phone.listen", json!({"bind": bind})).await;
		assert_eq!(r["type"], "rpc_error", "{bind}: {r}");
	}
	drop(host.server);
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_servers_core_serves_phones() {
	let mut host = start(false).await;
	let r = desk(&mut host, "phone.listen", json!({"bind":"127.0.0.1"})).await;
	assert_eq!(r["type"], "rpc_error", "{r}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_paired_device_signs_in_over_nk_and_its_requests_are_audited() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	let id = pair(&host, Scopes::full_control());
	let mut p = phone(&host, port).await;
	p.auth(&id, Purpose::Auth).await;
	let ready = p.next().await.unwrap();
	assert_eq!(ready["type"], "ready", "{ready}");
	assert_eq!(ready["device"]["id"], id.as_str());
	let me = p.request(2, "device.self").await;
	assert_eq!(me["type"], "response", "{me}");
	assert_eq!(me["result"]["name"], "Pixel");
	// Not in the phone's table: a desk method is refused, and so is phone.*.
	for (n, method) in [(3, "core.shutdown"), (4, "phone.status"), (5, "vault.list")] {
		let r = p.request(n, method).await;
		assert_eq!(r["type"], "rpc_error", "{method}: {r}");
	}
	let db = qursor_core::db::Db::open(host.dir.path()).unwrap();
	let audit = db.read(|c| phones::audit_list(c, Some(&id), None, 10)).unwrap();
	let rows: Vec<_> = audit.iter().map(|r| (r.method.as_str(), r.result.as_str())).collect();
	assert_eq!(
		rows,
		[
			("vault.list", "denied:unknown"),
			("phone.status", "denied:unknown"),
			("core.shutdown", "denied:unknown"),
			("device.self", "ok")
		]
	);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_proof_for_another_purpose_or_handshake_is_refused() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	let id = pair(&host, Scopes::full_control());
	let mut p = phone(&host, port).await;
	p.auth(&id, Purpose::Redeem).await;
	assert_eq!(p.next().await.unwrap()["code"], 4001);
	// A proof signed on one connection, replayed on another.
	let old = phone(&host, port).await;
	let mut p = phone(&host, port).await;
	let sig = proof::sign(&device_key(), Purpose::Auth, &old.hash, &[]);
	p.send_json(json!({"type":"auth","deviceId":id,"sig":B64.encode(sig)})).await;
	assert_eq!(p.next().await.unwrap()["code"], 4001);
	assert_eq!(p.next().await, Err(Some(4001)));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_revoked_or_unknown_device_is_told_to_pair_again() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	let id = pair(&host, Scopes::full_control());
	let db = qursor_core::db::Db::open(host.dir.path()).unwrap();
	db.with(|c| phones::revoke(c, &id, "desk", now())).unwrap();
	let mut p = phone(&host, port).await;
	p.auth(&id, Purpose::Auth).await;
	assert_eq!(p.next().await.unwrap()["code"], 4003);
	// An unknown id fails like a wrong key: the codes do not tell a stranger
	// which ids exist.
	let mut p = phone(&host, port).await;
	p.auth("nobody", Purpose::Auth).await;
	assert_eq!(p.next().await.unwrap()["code"], 4001);
}

#[tokio::test(flavor = "multi_thread")]
async fn closing_the_listener_closes_its_phones_and_it_opens_again_on_the_same_port() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	let id = pair(&host, Scopes::full_control());
	let mut p = phone(&host, port).await;
	p.auth(&id, Purpose::Auth).await;
	assert_eq!(p.next().await.unwrap()["type"], "ready");
	let r = desk(&mut host, "phone.listen", json!({"bind": null})).await;
	assert_eq!(r["result"]["listening"], false, "{r}");
	assert!(p.next().await.is_err(), "the phone is closed with the listener");
	let again = desk(&mut host, "phone.listen", json!({"bind":"127.0.0.1","port":port})).await;
	assert_eq!(again["result"]["port"], port, "{again}");
	let again = desk(&mut host, "phone.listen", json!({"bind":"127.0.0.1","port":port})).await;
	assert_eq!(again["result"]["listening"], true, "the same address twice: {again}");
}

#[tokio::test(flavor = "multi_thread")]
async fn silent_connections_cannot_hold_the_listener_shut() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	let id = pair(&host, Scopes::full_control());
	let mut idle = Vec::new();
	for _ in 0..16 {
		let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
		let req = format!("ws://127.0.0.1:{port}/locus/1").into_client_request().unwrap();
		idle.push(tokio_tungstenite::client_async(req, stream).await.unwrap().0);
	}
	// The seventeenth is closed at once, before its websocket handshake.
	let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
	let req = format!("ws://127.0.0.1:{port}/locus/1").into_client_request().unwrap();
	assert!(tokio_tungstenite::client_async(req, stream).await.is_err());
	// The silent ones time out (4002) and free their places.
	for ws in &mut idle {
		match tokio::time::timeout(Duration::from_secs(25), ws.next()).await.unwrap() {
			Some(Ok(Message::Close(Some(f)))) => assert_eq!(u16::from(f.code), 4002),
			other => panic!("expected a close: {other:?}"),
		}
	}
	tokio::time::sleep(Duration::from_millis(100)).await;
	let mut p = phone(&host, port).await;
	p.auth(&id, Purpose::Auth).await;
	assert_eq!(p.next().await.unwrap()["type"], "ready");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_browser_or_another_path_is_refused_before_noise() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
	let mut req = format!("ws://127.0.0.1:{port}/locus/1").into_client_request().unwrap();
	req.headers_mut().insert("Origin", "https://evil.example".parse().unwrap());
	assert!(tokio_tungstenite::client_async(req, stream).await.is_err());
	let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
	let req = format!("ws://127.0.0.1:{port}/").into_client_request().unwrap();
	assert!(tokio_tungstenite::client_async(req, stream).await.is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_with_another_host_key_cannot_finish_the_handshake() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
	let req = format!("ws://127.0.0.1:{port}/locus/1").into_client_request().unwrap();
	let mut ws = tokio_tungstenite::client_async(req, stream).await.unwrap().0;
	let (_, wrong) = noise::generate_keypair().unwrap();
	let mut hs = noise::initiator(&host.host_id, &wrong).unwrap();
	let mut buf = vec![0u8; MAX_MESSAGE];
	let n = hs.write_message(&[], &mut buf).unwrap();
	ws.send(Message::Binary(buf[..n].to_vec().into())).await.unwrap();
	match tokio::time::timeout(Duration::from_secs(10), ws.next()).await.unwrap() {
		Some(Ok(Message::Close(Some(f)))) => assert_eq!(u16::from(f.code), 4001),
		other => panic!("expected a close: {other:?}"),
	}
}

/// A second desk connection, with its own events.
async fn second_desk(host: &Host) -> Ws {
	desk_of(host, "app").await
}

async fn desk_of(host: &Host, client_type: &str) -> Ws {
	let stream = TcpStream::connect(("127.0.0.1", host.server.port)).await.unwrap();
	let req = format!("ws://127.0.0.1:{}/", host.server.port).into_client_request().unwrap();
	let mut ws = tokio_tungstenite::client_async(req, stream).await.unwrap().0;
	let hello = json!({"type":"hello","secret":host.server.secret,"clientId":"t2","clientType":client_type,
		"protocolVersion":1,"appVersion":"test","capabilities":[]});
	ws.send(Message::Text(hello.to_string().into())).await.unwrap();
	next_json(&mut ws).await;
	ws
}

async fn offer(host: &mut Host, role: &str, scopes: Value, port: u16) -> Value {
	let params = json!({"role": role, "scopes": scopes, "hostName": "vps",
		"endpoints": [format!("ws://127.0.0.1:{port}/locus/1")]});
	desk(host, "phone.offer", params).await
}

async fn pair_request(ws: &mut Ws) -> Value {
	loop {
		let v = next_json(ws).await;
		if v["type"] == "event" && v["event"] == "phonePairRequest" {
			return v["payload"].clone();
		}
	}
}

fn use_key() -> SigningKey {
	SigningKey::from_slice(&[8; 32]).unwrap()
}

impl Phone {
	/// Redeems the offer's ticket with this test's two keys.
	async fn redeem(&mut self, url: &str, name: &str) {
		let offer = locus_wire::offer::Offer::from_url(url).unwrap();
		let sig_conn = proof::sign(&device_key(), Purpose::Redeem, &self.hash, &[]);
		let sig_use = proof::sign(&use_key(), Purpose::RegisterUse, &self.hash, &[]);
		self.send_json(json!({"type":"redeem","ticket":B64.encode(offer.ticket_bytes().unwrap()),
			"deviceName":name,
			"connKey":B64.encode(proof::public_sec1(&device_key())),
			"useKey":B64.encode(proof::public_sec1(&use_key())),
			"sigConn":B64.encode(sig_conn),"sigUse":B64.encode(sig_use)}))
			.await;
	}
}

#[tokio::test(flavor = "multi_thread")]
async fn a_scanned_offer_pairs_the_phone_once_the_desk_allows_it() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	let o = offer(
		&mut host,
		"owner",
		json!(["read", "answer", "input", "lifecycle", "device-self"]),
		port,
	)
	.await;
	assert_eq!(o["type"], "response", "{o}");
	let url = o["result"]["url"].as_str().unwrap().to_string();
	let offer_id = o["result"]["offerId"].as_str().unwrap().to_string();
	assert!(url.starts_with("locus://pair?code="));
	let mut p = phone(&host, port).await;
	p.redeem(&url, "Pixel 9").await;
	let req = pair_request(&mut host.desk).await;
	assert_eq!(req["offerId"], offer_id.as_str());
	assert_eq!(req["deviceName"], "Pixel 9");
	assert_eq!(req["fingerprint"], phones::fingerprint(&proof::public_sec1(&device_key())));
	let allowed = desk(&mut host, "phone.allow", json!({"offerId": offer_id, "allow": true})).await;
	assert_eq!(allowed["type"], "response", "{allowed}");
	let id = allowed["result"]["id"].as_str().unwrap().to_string();
	let ready = p.next().await.unwrap();
	assert_eq!(ready["type"], "ready", "{ready}");
	assert_eq!(ready["device"]["id"], id.as_str());
	assert_eq!(ready["device"]["role"], "owner");
	// The stored keys are the phone's, and it signs in with them next time.
	let db = qursor_core::db::Db::open(host.dir.path()).unwrap();
	let d = db.read(|c| phones::get(c, &id)).unwrap().unwrap();
	assert_eq!(d.use_key, proof::public_sec1(&use_key()));
	let mut again = phone(&host, port).await;
	again.auth(&id, Purpose::Auth).await;
	assert_eq!(again.next().await.unwrap()["type"], "ready");
	// The code was used once: scanned again, it is refused.
	let mut late = phone(&host, port).await;
	late.redeem(&url, "Other").await;
	assert_eq!(late.next().await.unwrap()["code"], 4004);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_denied_or_cancelled_offer_stores_nothing() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	for decision in ["deny", "cancel"] {
		let o = offer(&mut host, "owner", json!(["read"]), port).await;
		let url = o["result"]["url"].as_str().unwrap().to_string();
		let offer_id = o["result"]["offerId"].as_str().unwrap().to_string();
		let mut p = phone(&host, port).await;
		p.redeem(&url, "Pixel").await;
		pair_request(&mut host.desk).await;
		let r = if decision == "deny" {
			desk(&mut host, "phone.allow", json!({"offerId": offer_id, "allow": false})).await
		} else {
			desk(&mut host, "phone.cancelOffer", json!({"offerId": offer_id})).await
		};
		assert_eq!(r["type"], "response", "{decision}: {r}");
		assert_eq!(p.next().await.unwrap()["code"], 4005, "{decision}");
	}
	let db = qursor_core::db::Db::open(host.dir.path()).unwrap();
	assert!(db.read(phones::list).unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_offer_ends_with_the_desk_connection_that_made_it() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	let mut other = second_desk(&host).await;
	let params = json!({"role":"owner","scopes":["read"],"hostName":"vps",
		"endpoints":[format!("ws://127.0.0.1:{port}/locus/1")]});
	let msg = json!({"type":"request","requestId":9,"method":"phone.offer","params":params});
	other.send(Message::Text(msg.to_string().into())).await.unwrap();
	let o = loop {
		let v = next_json(&mut other).await;
		if v["requestId"] == 9 {
			break v;
		}
	};
	let url = o["result"]["url"].as_str().unwrap().to_string();
	other.close(None).await.unwrap();
	drop(other);
	tokio::time::sleep(Duration::from_millis(200)).await;
	let mut p = phone(&host, port).await;
	p.redeem(&url, "Pixel").await;
	assert_eq!(p.next().await.unwrap()["code"], 4004);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_teammates_typing_is_a_separate_choice_and_an_offer_needs_the_listener() {
	let mut host = start(true).await;
	let r = offer(&mut host, "owner", json!(["read"]), 1).await;
	assert_eq!(r["type"], "rpc_error", "no listener: {r}");
	let port = listen(&mut host).await;
	let full = json!(["read", "answer", "input", "lifecycle", "device-self"]);
	let r = offer(&mut host, "teammate", full.clone(), port).await;
	assert_eq!(r["type"], "rpc_error", "{r}");
	let params = json!({"role":"teammate","scopes":full,"hostName":"vps","teammateInput":true,
		"endpoints":[format!("ws://127.0.0.1:{port}/locus/1")]});
	assert_eq!(desk(&mut host, "phone.offer", params).await["type"], "response");
	let r = offer(&mut host, "teammate", json!(["read", "answer", "device-self"]), port).await;
	assert_eq!(r["type"], "response", "{r}");
	let r = offer(&mut host, "owner", json!([]), port).await;
	assert_eq!(r["type"], "rpc_error", "no scope: {r}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_redeem_with_a_bad_signature_never_reaches_the_desk() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	let o = offer(&mut host, "owner", json!(["read"]), port).await;
	let url = o["result"]["url"].as_str().unwrap().to_string();
	let offer = locus_wire::offer::Offer::from_url(&url).unwrap();
	let mut p = phone(&host, port).await;
	// Signed with the use key where the connection key must sign.
	let wrong = proof::sign(&use_key(), Purpose::Redeem, &p.hash, &[]);
	let sig_use = proof::sign(&use_key(), Purpose::RegisterUse, &p.hash, &[]);
	p.send_json(json!({"type":"redeem","ticket":B64.encode(offer.ticket_bytes().unwrap()),
		"deviceName":"Pixel","connKey":B64.encode(proof::public_sec1(&device_key())),
		"useKey":B64.encode(proof::public_sec1(&use_key())),
		"sigConn":B64.encode(wrong),"sigUse":B64.encode(sig_use)}))
		.await;
	assert_eq!(p.next().await.unwrap()["code"], 4001);
	// The offer is still open: a good redeem gets to the desk.
	let mut good = phone(&host, port).await;
	good.redeem(&url, "Pixel").await;
	assert_eq!(pair_request(&mut host.desk).await["deviceName"], "Pixel");
}

async fn request_on(ws: &mut Ws, id: u64, method: &str, params: Value) -> Value {
	let msg = json!({"type":"request","requestId":id,"method":method,"params":params});
	ws.send(Message::Text(msg.to_string().into())).await.unwrap();
	loop {
		let v = next_json(ws).await;
		if v["requestId"] == id {
			return v;
		}
	}
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_offering_app_decides_and_every_app_is_told() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	let mut other = second_desk(&host).await;
	// A client that is not the app cannot offer or open the listener.
	let stream = TcpStream::connect(("127.0.0.1", host.server.port)).await.unwrap();
	let req = format!("ws://127.0.0.1:{}/", host.server.port).into_client_request().unwrap();
	let mut cli = tokio_tungstenite::client_async(req, stream).await.unwrap().0;
	let hello = json!({"type":"hello","secret":host.server.secret,"clientId":"agent","clientType":"cli",
		"protocolVersion":1,"appVersion":"test","capabilities":[]});
	cli.send(Message::Text(hello.to_string().into())).await.unwrap();
	next_json(&mut cli).await;
	let params = json!({"role":"owner","scopes":["read"],"hostName":"vps",
		"endpoints":[format!("ws://127.0.0.1:{port}/locus/1")]});
	for (method, p) in
		[("phone.offer", params.clone()), ("phone.listen", json!({"bind":"127.0.0.1"}))]
	{
		let r = request_on(&mut cli, 5, method, p).await;
		assert_eq!(r["error"]["kind"], "Unauthenticated", "{method}: {r}");
	}
	let o = offer(&mut host, "owner", json!(["read"]), port).await;
	let url = o["result"]["url"].as_str().unwrap().to_string();
	let offer_id = o["result"]["offerId"].as_str().unwrap().to_string();
	let mut p = phone(&host, port).await;
	p.redeem(&url, "Pixel").await;
	pair_request(&mut host.desk).await;
	// Another window cannot decide or cancel it.
	for (method, params) in [
		("phone.allow", json!({"offerId": offer_id, "allow": true})),
		("phone.cancelOffer", json!({"offerId": offer_id})),
	] {
		let r = request_on(&mut other, 7, method, params).await;
		assert_eq!(r["error"]["kind"], "Unauthenticated", "{method}: {r}");
	}
	let allowed = desk(&mut host, "phone.allow", json!({"offerId": offer_id, "allow": true})).await;
	let id = allowed["result"]["id"].as_str().unwrap().to_string();
	// The other window is told, so a pairing it did not make is seen.
	let told = loop {
		let v = next_json(&mut other).await;
		if v["type"] == "event" && v["event"] == "phonePaired" {
			break v["payload"].clone();
		}
	};
	assert_eq!(told["device"]["id"], id.as_str());
	assert_eq!(told["allowedBy"], "app");
	assert!(told["device"].get("connKey").is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_offer_cannot_exceed_the_hosts_cap() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	let db = qursor_core::db::Db::open(host.dir.path()).unwrap();
	db.with(|c| {
		phones::set_cap(
			c,
			Scopes::of(&[locus_wire::scopes::Scope::Read, locus_wire::scopes::Scope::Answer]),
		)
	})
	.unwrap();
	let r = offer(&mut host, "owner", json!(["read", "answer", "input"]), port).await;
	assert_eq!(r["type"], "rpc_error", "{r}");
	let r = offer(&mut host, "owner", json!(["read", "answer"]), port).await;
	assert_eq!(r["type"], "response", "{r}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_that_leaves_while_waiting_spends_the_offer_and_pairs_nothing() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	let o = offer(&mut host, "owner", json!(["read"]), port).await;
	let url = o["result"]["url"].as_str().unwrap().to_string();
	let offer_id = o["result"]["offerId"].as_str().unwrap().to_string();
	let mut p = phone(&host, port).await;
	p.redeem(&url, "Pixel").await;
	pair_request(&mut host.desk).await;
	p.ws.close(None).await.unwrap();
	drop(p);
	tokio::time::sleep(Duration::from_millis(200)).await;
	let r = desk(&mut host, "phone.allow", json!({"offerId": offer_id, "allow": true})).await;
	assert_eq!(r["type"], "rpc_error", "{r}");
	let db = qursor_core::db::Db::open(host.dir.path()).unwrap();
	assert!(db.read(phones::list).unwrap().is_empty());
}

impl Phone {
	/// The next sealed terminal frame: `(op, slot, payload)`.
	async fn next_frame(&mut self) -> (u8, u16, Vec<u8>) {
		loop {
			match tokio::time::timeout(Duration::from_secs(10), self.ws.next()).await.unwrap() {
				Some(Ok(Message::Binary(b))) => {
					let mut piece = vec![0u8; b.len()];
					let n = self.t.read_message(&b, &mut piece).unwrap();
					if let Some(m) = self.j.push(&piece[..n]).unwrap() {
						if m[0] != codec::JSON {
							return (m[0], u16::from_be_bytes([m[1], m[2]]), m[3..].to_vec());
						}
					}
				}
				Some(Ok(_)) => continue,
				other => panic!("no frame: {other:?}"),
			}
		}
	}

	async fn call(&mut self, id: u64, method: &str, params: Value) -> Value {
		self.send_json(json!({"type":"request","requestId":id,"method":method,"params":params}))
			.await;
		loop {
			let v = self.next().await.expect("connection open");
			if v["requestId"] == id {
				return v;
			}
		}
	}
}

async fn signed_in(host: &Host, port: u16, id: &str) -> Phone {
	let mut p = phone(host, port).await;
	p.auth(id, Purpose::Auth).await;
	assert_eq!(p.next().await.unwrap()["type"], "ready");
	p
}

#[test]
fn a_phone_with_read_attaches_to_a_terminal_and_gets_its_screen() {
	let _lock = qursor_core::test_support::spawn_lock();
	qursor_core::test_support::runtime().block_on(async {
		let mut host = start(true).await;
		let port = listen(&mut host).await;
		let cwd = tempfile::tempdir().unwrap();
		let shell = desk(
			&mut host,
			"shell.spawn",
			json!({"clientKey":"shell:t","projectId":"p1","cwd":cwd.path(),"cols":80,"rows":24}),
		)
		.await;
		let terminal_id = shell["result"]["id"].as_str().unwrap().to_string();
		let id = pair(&host, Scopes::watch_and_answer());
		let mut p = signed_in(&host, port, &id).await;
		let list = p.call(2, "terminal.list", json!({})).await;
		assert!(
			list["result"].as_array().unwrap().iter().any(|t| t["id"] == terminal_id.as_str()),
			"{list}"
		);
		p.send_json(json!({"type":"request","requestId":3,"method":"terminal.attach",
			"params":{"terminalId":terminal_id,"snapshot":true}}))
			.await;
		let (op, _, _) = p.next_frame().await;
		assert_eq!(op, 4, "the snapshot begins before anything else");
		// Watch and answer cannot start anything.
		let r = p
			.call(
				4,
				"session.start",
				json!({"clientKey":"shell:p","projectId":"p1","cwd":cwd.path(),"cols":80,"rows":24}),
			)
			.await;
		assert_eq!(r["error"]["kind"], "Unauthenticated", "{r}");
		let kill = p.call(5, "terminal.kill", json!({"terminalId": terminal_id})).await;
		assert_eq!(kill["type"], "rpc_error", "killing needs a confirmation: {kill}");
		let db = qursor_core::db::Db::open(host.dir.path()).unwrap();
		let audit = db.read(|c| phones::audit_list(c, Some(&id), None, 2)).unwrap();
		assert_eq!(audit[1].result, "denied:scope");
		assert_eq!(audit[0].result, "denied:unknown");
		desk(&mut host, "terminal.kill", json!({"terminalId": terminal_id})).await;
	});
}

#[tokio::test(flavor = "multi_thread")]
async fn a_revoke_or_a_new_cap_closes_the_phone_and_applies_on_its_next_sign_in() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	let id = pair(&host, Scopes::full_control());
	let mut p = signed_in(&host, port, &id).await;
	let devices = desk(&mut host, "phone.devices", json!({})).await;
	assert_eq!(devices["result"][0]["id"], id.as_str(), "{devices}");
	let r = desk(&mut host, "phone.setCap", json!({"cap": ["device-self"]})).await;
	assert_eq!(r["type"], "response", "{r}");
	assert!(p.next().await.is_err(), "a new cap closes the phone");
	let mut p = signed_in(&host, port, &id).await;
	let r = p.call(2, "terminal.list", json!({})).await;
	assert_eq!(r["error"]["kind"], "Unauthenticated", "under the cap: {r}");
	let r = desk(&mut host, "phone.revoke", json!({"deviceId": id})).await;
	assert_eq!(r["result"]["revoked"][0], id.as_str(), "{r}");
	assert!(p.next().await.is_err(), "a revoke closes the phone");
	let mut again = phone(&host, port).await;
	again.auth(&id, Purpose::Auth).await;
	assert_eq!(again.next().await.unwrap()["code"], 4003);
	let audit = desk(&mut host, "phone.audit", json!({"deviceId": id})).await;
	assert_eq!(audit["result"][0]["method"], "terminal.list", "{audit}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_phone_can_revoke_itself_and_is_rate_limited() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	let id = pair(&host, Scopes::full_control());
	let mut p = signed_in(&host, port, &id).await;
	for n in 0..60u64 {
		p.send_json(
			json!({"type":"request","requestId":100 + n,"method":"device.self","params":{}}),
		)
		.await;
	}
	let mut limited = 0;
	let mut answered = 0;
	while answered < 60 {
		let v = p.next().await.unwrap();
		if v["requestId"].as_u64().is_some_and(|n| n >= 100) {
			answered += 1;
			if v["error"]["kind"] == "Conflict" {
				limited += 1;
			}
		}
	}
	assert!(limited >= 15, "{limited} of 60 refused");
	let audit = desk(&mut host, "phone.audit", json!({"deviceId": id})).await;
	let rows = audit["result"].as_array().unwrap();
	let rate = rows.iter().filter(|r| r["result"] == "denied:rate").count();
	assert!((1..limited).contains(&rate), "{rate} rate rows for {limited} refusals");
	tokio::time::sleep(Duration::from_secs(1)).await;
	let r = p.call(2, "device.revokeSelf", json!({})).await;
	assert_eq!(r["type"], "response", "{r}");
	assert!(p.next().await.is_err(), "closed after revoking itself");
	let mut again = phone(&host, port).await;
	again.auth(&id, Purpose::Auth).await;
	assert_eq!(again.next().await.unwrap()["code"], 4003);
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_desktop_pairs_or_changes_the_phones() {
	let host = start(true).await;
	let mut cli = desk_of(&host, "cli").await;
	for (n, m) in
		["phone.audit", "phone.setScopes", "phone.setCap", "phone.listen"].iter().enumerate()
	{
		let r = request_on(&mut cli, 10 + n as u64, m, json!({})).await;
		assert_eq!(r["error"]["kind"], "Unauthenticated", "{m}: {r}");
	}
	// Listing and revoking are for any client (ADR-0146).
	for (n, m) in ["phone.status", "phone.devices"].iter().enumerate() {
		let r = request_on(&mut cli, 20 + n as u64, m, json!({})).await;
		assert_eq!(r["type"], "response", "{m}: {r}");
	}
	// A window is the desktop as much as the app is (ADR-0143).
	let mut window = desk_of(&host, "renderer").await;
	let r = request_on(&mut window, 21, "phone.devices", json!({})).await;
	assert_eq!(r["type"], "response", "{r}");
	let status = request_on(&mut window, 22, "phone.status", json!({})).await;
	assert!(status["result"]["candidates"].is_array(), "{status}");
}

#[tokio::test(flavor = "multi_thread")]
async fn new_scopes_close_the_phone_and_typing_needs_input() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	let id = pair(&host, Scopes::of(&[Scope::Read, Scope::Lifecycle]));
	let mut p = signed_in(&host, port, &id).await;
	let spawn = json!({"sessionId": "s", "cwd": "/tmp", "cols": 80, "rows": 24,
		"initialPrompt": "run rm -rf ~"});
	let r = p.call(2, "terminal.spawn", spawn).await;
	assert_eq!(r["error"]["kind"], "Unauthenticated", "a first message is typing: {r}");
	let r =
		desk(&mut host, "phone.setScopes", json!({"deviceId": id, "scopes": ["read", "answer"]}))
			.await;
	assert_eq!(r["type"], "response", "{r}");
	assert!(p.next().await.is_err(), "new scopes close the phone");
	let mut p = signed_in(&host, port, &id).await;
	let r = p
		.call(3, "agentTerminal.answer", json!({"id": "x", "run": false, "command": "rm -rf ~"}))
		.await;
	assert_eq!(r["error"]["kind"], "Unauthenticated", "an edited command is typing: {r}");
	let r = p.call(4, "terminal.spawn", json!({"sessionId": "s", "cols": 80, "rows": 24})).await;
	assert_eq!(r["error"]["kind"], "Unauthenticated", "lifecycle was taken away: {r}");
}

/// The core's record and lock, as the binary writes them, so the shell finds
/// this in-process core.
fn as_running(host: &Host) -> std::fs::File {
	let dir = record::core_dir(host.dir.path()).unwrap();
	let lock = record::lock(&dir).unwrap().expect("nobody holds the lock");
	let rec = record::Record {
		pid: std::process::id(),
		protocol_version: 1,
		app_version: "test".into(),
		port: host.server.port,
		secret: host.server.secret.clone(),
	};
	record::write(&dir, &rec).unwrap();
	lock
}

async fn shell_run(host: &Host, cmd: Command) -> anyhow::Result<String> {
	let dir = host.dir.path().to_path_buf();
	tokio::task::spawn_blocking(move || {
		let mut out = vec![];
		shell::phones(&dir, &cmd, &mut out).map(|()| String::from_utf8(out).unwrap())
	})
	.await
	.unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn the_servers_shell_lists_and_revokes_a_phone_and_its_connection_closes() {
	let mut host = start(true).await;
	let port = listen(&mut host).await;
	let id = pair(&host, Scopes::full_control());
	let mut p = signed_in(&host, port, &id).await;
	// With no core.json, a locked folder is a core that cannot be reached.
	let lock = as_running(&host);
	std::fs::remove_file(host.dir.path().join("core/core.json")).unwrap();
	let err = shell_run(&host, Command::List).await.unwrap_err();
	assert!(err.downcast_ref::<shell::Unreachable>().is_some(), "{err:#}");
	// A stale record: a wrong secret, or a port nobody listens on.
	let core = host.dir.path().join("core");
	for (secret, port) in [("wrong".to_string(), host.server.port), (host.server.secret.clone(), 1)]
	{
		let rec = record::Record {
			pid: 1,
			protocol_version: 1,
			app_version: "test".into(),
			port,
			secret,
		};
		record::write(&core, &rec).unwrap();
		let err = shell_run(&host, Command::List).await.unwrap_err();
		assert!(err.downcast_ref::<shell::Unreachable>().is_some(), "{err:#}");
	}
	drop(lock);
	let _lock = as_running(&host);
	let listed = shell_run(&host, Command::List).await.unwrap();
	assert!(listed.starts_with(&format!("{id}\t")), "{listed}");
	assert!(listed.trim_end().ends_with("\tlive"), "{listed}");
	let err = shell_run(&host, Command::Revoke("nobody".into())).await.unwrap_err();
	assert!(err.to_string().contains("no phone"), "{err:#}");
	let out = shell_run(&host, Command::Revoke(id.clone())).await.unwrap();
	assert_eq!(out, format!("revoked {id}\n"));
	assert!(p.next().await.is_err(), "a revoke from the shell closes the phone");
	let devices = desk(&mut host, "phone.devices", json!({})).await;
	assert_eq!(devices["result"][0]["revokedReason"], shell::REASON, "{devices}");
	// Again: already revoked, so nothing to do.
	assert_eq!(shell_run(&host, Command::Revoke(id)).await.unwrap(), "");
}

#[test]
fn with_no_core_the_shell_edits_the_database() {
	let dir = tempfile::TempDir::new().unwrap();
	let empty = shell::phones(dir.path(), &Command::List, &mut vec![]).unwrap_err();
	assert!(empty.downcast_ref::<qursor_core::db::NotReady>().is_some(), "{empty:#}");
	let db = qursor_core::db::Db::open(dir.path()).unwrap();
	let conn_key = proof::public_sec1(&device_key());
	let d = db
		.with(|c| {
			phones::insert(
				c,
				&NewDevice {
					name: "Pixel",
					role: Role::Owner,
					scopes: Scopes::full_control(),
					conn_key: &conn_key,
					use_key: &conn_key,
				},
				now(),
			)
		})
		.unwrap();
	drop(db);
	let mut out = vec![];
	shell::phones(dir.path(), &Command::Revoke(d.fingerprint.clone()), &mut out).unwrap();
	assert_eq!(String::from_utf8(out).unwrap(), format!("revoked {}\n", d.id));
	let mut out = vec![];
	shell::phones(dir.path(), &Command::List, &mut out).unwrap();
	assert!(String::from_utf8(out).unwrap().trim_end().ends_with("\trevoked"));
}

/// `confirm.run`'s params for a prepare's answer, signed over `hash`.
fn signed_run(prepared: &Value, purpose: Purpose, hash: &[u8]) -> Value {
	let nonce = prepared["nonce"].as_str().unwrap();
	let summary = prepared["summary"].as_str().unwrap();
	let raw = B64.decode(nonce).unwrap();
	let sig = proof::sign(&device_key(), purpose, hash, &[&raw, summary.as_bytes()]);
	json!({"nonce": nonce, "sig": B64.encode(sig)})
}

impl Phone {
	/// `confirm.prepare`, then `confirm.run` signed for `purpose`.
	async fn confirm(&mut self, id: u64, method: &str, params: Value, purpose: Purpose) -> Value {
		let r = self.call(id, "confirm.prepare", json!({"method": method, "params": params})).await;
		if r["type"] != "response" {
			return r;
		}
		let hash = self.hash.clone();
		let run = signed_run(&r["result"], purpose, &hash);
		self.call(id + 1, "confirm.run", run).await
	}
}

#[test]
fn a_phone_kills_a_terminal_only_with_a_signed_confirmation() {
	let _lock = qursor_core::test_support::spawn_lock();
	qursor_core::test_support::runtime().block_on(async {
		let mut host = start(true).await;
		let port = listen(&mut host).await;
		let cwd = tempfile::tempdir().unwrap();
		let shell = desk(
			&mut host,
			"shell.spawn",
			json!({"clientKey":"shell:c","projectId":"p1","cwd":cwd.path(),"cols":80,"rows":24}),
		)
		.await;
		let terminal = shell["result"]["id"].as_str().unwrap().to_string();
		let kill = json!({"id": terminal});
		// Watch and answer may not even ask.
		let watcher = pair(&host, Scopes::watch_and_answer());
		let mut w = signed_in(&host, port, &watcher).await;
		let r = w.confirm(2, "terminal.kill", kill.clone(), Purpose::Confirm).await;
		assert_eq!(r["error"]["kind"], "Unauthenticated", "{r}");
		drop(w);
		let id = pair(&host, Scopes::full_control());
		let mut p = signed_in(&host, port, &id).await;
		let r = p.call(2, "confirm.run", json!({"nonce": "", "sig": ""})).await;
		assert_eq!(r["error"]["kind"], "InvalidInput", "nothing prepared: {r}");
		let r = p.confirm(3, "terminal.kill", json!({"id": "nope"}), Purpose::Confirm).await;
		assert_eq!(r["error"]["kind"], "NotFound", "{r}");
		let r = p.call(5, "confirm.prepare", json!({"method": "vault.unlock", "params": {}})).await;
		assert_eq!(r["error"]["kind"], "NotFound", "only listed calls: {r}");
		let first =
			p.call(6, "confirm.prepare", json!({"method": "terminal.kill", "params": kill})).await;
		let summary = first["result"]["summary"].as_str().unwrap();
		assert!(summary.starts_with("Kill the shell in "), "{first}");
		assert!(summary.ends_with(&format!("(terminal {})", &terminal[..8])), "{summary}");
		// A second dialog replaces the first; the first's answer leaves it waiting.
		let second =
			p.call(7, "confirm.prepare", json!({"method": "terminal.kill", "params": kill})).await;
		let hash = p.hash.clone();
		let r =
			p.call(8, "confirm.run", signed_run(&first["result"], Purpose::Confirm, &hash)).await;
		assert_eq!(r["error"]["kind"], "Conflict", "{r}");
		// Signed for another session, then the same nonce again.
		let elsewhere = signed_run(&second["result"], Purpose::Confirm, &[9; 32]);
		let r = p.call(9, "confirm.run", elsewhere).await;
		assert_eq!(r["error"]["kind"], "Unauthenticated", "{r}");
		let again = signed_run(&second["result"], Purpose::Confirm, &hash);
		let r = p.call(10, "confirm.run", again).await;
		assert_eq!(r["error"]["kind"], "InvalidInput", "a nonce is used once: {r}");
		let r = p.confirm(11, "terminal.kill", kill.clone(), Purpose::Lease).await;
		assert_eq!(r["error"]["kind"], "Unauthenticated", "another purpose: {r}");
		let r = p.confirm(20, "terminal.kill", kill.clone(), Purpose::Confirm).await;
		assert_eq!(r["type"], "response", "{r}");
		// The terminal leaves the list once its process is reaped.
		let mut gone = false;
		for n in 0..50 {
			let list = p.call(100 + n, "terminal.list", json!({})).await;
			if !list["result"].as_array().unwrap().iter().any(|t| t["id"] == terminal.as_str()) {
				gone = true;
				break;
			}
			tokio::time::sleep(Duration::from_millis(100)).await;
		}
		assert!(gone, "the confirmed kill ended the terminal");
		// A folder whose name reorders what is shown is not confirmed here.
		let odd = cwd.path().join("a\u{202e}b");
		std::fs::create_dir(&odd).unwrap();
		let shell = desk(
			&mut host,
			"shell.spawn",
			json!({"clientKey":"shell:o","projectId":"p1","cwd":odd,"cols":80,"rows":24}),
		)
		.await;
		let odd_id = shell["result"]["id"].as_str().unwrap().to_string();
		let r = p.confirm(30, "terminal.kill", json!({"id": odd_id}), Purpose::Confirm).await;
		assert_eq!(r["error"]["kind"], "InvalidInput", "hidden text: {r}");
		desk(&mut host, "terminal.kill", json!({"id": odd_id})).await;
		// Run is only confirmed; No is a plain answer.
		let r = p.call(13, "agentTerminal.answer", json!({"id": "x", "run": true})).await;
		assert_eq!(r["error"]["kind"], "Unauthenticated", "{r}");
		let r = p.call(14, "agentTerminal.answer", json!({"id": "x", "run": false})).await;
		assert_eq!(r["error"]["kind"], "NotFound", "a No reaches the answer: {r}");
		let r = p
			.confirm(15, "agentTerminal.answer", json!({"id": "x", "run": true}), Purpose::Confirm)
			.await;
		assert_eq!(r["error"]["kind"], "NotFound", "{r}");
		let r = p.call(17, "agentTerminal.pending", json!({})).await;
		assert_eq!(r["result"], json!([]), "{r}");
		let db = qursor_core::db::Db::open(host.dir.path()).unwrap();
		let audit = db.read(|c| phones::audit_list(c, Some(&id), None, 50)).unwrap();
		assert!(audit.iter().any(|a| a.result == "ok:terminal.kill"), "{audit:?}");
		assert!(audit.iter().any(|a| a.result == "denied:confirm"), "{audit:?}");
		assert!(audit.iter().any(|a| a.result == "denied:signature:terminal.kill"), "{audit:?}");
	});
}
