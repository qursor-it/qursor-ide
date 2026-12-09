//! The phone's client against a real service core, in-process: the pairing a
//! desk allows, sign-in with the keys it stored, calls inside the session, and
//! the refusals (F52).

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use locus_client::locus_wire::codec::{JSON, MAX_FROM_PHONE, MAX_NAME};
use locus_client::locus_wire::offer::Offer;
use locus_client::locus_wire::p256::ecdsa::SigningKey;
use locus_client::{
	connect, fingerprint, redeem, Conn, Error, Paired, Refused, Signer, SoftSigner,
};
use qursor_core::server::{self, Config, Server, Service};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

type Ws = WebSocketStream<TcpStream>;

struct Host {
	_server: Server,
	_dir: tempfile::TempDir,
	desk: Ws,
	next_id: u64,
}

async fn start() -> Host {
	let dir = tempfile::TempDir::new().unwrap();
	qursor_core::db::Db::open(dir.path()).unwrap();
	let config = Config {
		data_dir: dir.path().to_path_buf(),
		grace: Duration::from_secs(600),
		idle_exit: Duration::from_secs(600),
		parent_pid: None,
		service: Some(Service { port: 0, herdr: None }),
	};
	let server = server::start(config).await.expect("server starts");
	let stream = TcpStream::connect(("127.0.0.1", server.port)).await.unwrap();
	let req = format!("ws://127.0.0.1:{}/", server.port).into_client_request().unwrap();
	let mut desk = tokio_tungstenite::client_async(req, stream).await.unwrap().0;
	let hello = json!({"type":"hello","secret":server.secret,"clientId":"t","clientType":"app",
		"protocolVersion":1,"appVersion":"test","capabilities":[]});
	desk.send(Message::Text(hello.to_string().into())).await.unwrap();
	next_json(&mut desk).await;
	Host { _server: server, _dir: dir, desk, next_id: 1 }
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

impl Host {
	async fn call(&mut self, method: &str, params: Value) -> Value {
		self.next_id += 1;
		let id = self.next_id;
		let msg = json!({"type":"request","requestId":id,"method":method,"params":params});
		self.desk.send(Message::Text(msg.to_string().into())).await.unwrap();
		loop {
			let v = next_json(&mut self.desk).await;
			if v["requestId"] == id {
				assert_eq!(v["type"], "response", "{method}: {v}");
				return v["result"].clone();
			}
		}
	}

	async fn pair_request(&mut self) -> Value {
		loop {
			let v = next_json(&mut self.desk).await;
			if v["type"] == "event" && v["event"] == "phonePairRequest" {
				return v["payload"].clone();
			}
		}
	}

	/// Opens the listener on loopback and makes a code for a full-control phone.
	async fn offer(&mut self) -> (Offer, String) {
		let status = self.call("phone.listen", json!({"bind":"127.0.0.1","port":0})).await;
		let port = status["port"].as_u64().unwrap();
		let o = self
			.call(
				"phone.offer",
				json!({"role":"owner","scopes":["read","answer","input","lifecycle","device-self"],
					"hostName":"vps","endpoints":[format!("ws://127.0.0.1:{port}/locus/1")]}),
			)
			.await;
		let offer = Offer::from_url(o["url"].as_str().unwrap()).unwrap();
		(offer, o["offerId"].as_str().unwrap().to_string())
	}
}

fn key(seed: u8) -> SoftSigner {
	SoftSigner(SigningKey::from_slice(&[seed; 32]).unwrap())
}

/// Sends one request inside the session and waits for its answer.
async fn request(conn: &mut Conn, id: u64, method: &str, params: Value) -> Value {
	let msg = json!({"type":"request","requestId":id,"method":method,"params":params});
	let mut bytes = vec![JSON];
	bytes.extend_from_slice(msg.to_string().as_bytes());
	conn.sender().send(bytes).await.unwrap();
	loop {
		let m = tokio::time::timeout(Duration::from_secs(10), conn.recv())
			.await
			.expect("an answer in time")
			.expect("connection open")
			.expect("no error");
		if m[0] == JSON {
			let v: Value = serde_json::from_slice(&m[1..]).unwrap();
			if v["requestId"] == id {
				return v;
			}
		}
	}
}

/// Pairs a phone with keys 7 (connection) and 8 (per use); its `Paired`.
async fn pair(host: &mut Host) -> (Paired, Conn) {
	let (offer, offer_id) = host.offer().await;
	let o = offer.clone();
	let phone = tokio::spawn(async move { redeem(&o, "Pixel 9", &key(7), &key(8)).await });
	let req = host.pair_request().await;
	assert_eq!(req["deviceName"], "Pixel 9");
	// What the phone shows while it waits is what the desk shows at Allow.
	assert_eq!(req["fingerprint"], fingerprint(&key(7).public_sec1()).as_str());
	host.call("phone.allow", json!({"offerId": offer_id, "allow": true})).await;
	let (conn, ready) = phone.await.unwrap().expect("paired");
	assert_eq!(ready["type"], "ready");
	let paired = Paired {
		host_id: offer.host_id.clone(),
		host_key: offer.host_key_bytes().unwrap(),
		endpoints: offer.endpoints.clone(),
		device_id: ready["device"]["id"].as_str().unwrap().to_string(),
	};
	(paired, conn)
}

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

	// A host that is not the one the code names fails the handshake.
	let mut wrong = paired.clone();
	wrong.host_key = [1; 32];
	let err = connect(&wrong, &key(7)).await.err().expect("wrong host");
	assert!(matches!(err, Error::Protocol(_) | Error::Unreachable(_)), "{err:?}");
}
