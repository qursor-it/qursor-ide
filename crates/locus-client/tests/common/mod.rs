//! What the tests against a real service core share: a desk connection to an
//! in-process core, a code it offers and allows, and a phone's request.
#![allow(dead_code)] // Each test binary uses its own part of these helpers.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use locus_client::locus_wire::codec::JSON;
use locus_client::locus_wire::offer::Offer;
use locus_client::locus_wire::p256::ecdsa::SigningKey;
use locus_client::{fingerprint, redeem, Conn, Paired, Signer, SoftSigner};
use qursor_core::server::{self, Config, Server, Service};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

pub type Ws = WebSocketStream<TcpStream>;

pub struct Host {
	_server: Server,
	_dir: tempfile::TempDir,
	pub desk: Ws,
	next_id: u64,
	/// The phone listener's port once open: opening it again would close every
	/// phone on it.
	port: Option<u64>,
}

pub async fn start() -> Host {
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
	Host { _server: server, _dir: dir, desk, next_id: 1, port: None }
}

pub async fn next_json(ws: &mut Ws) -> Value {
	loop {
		match tokio::time::timeout(Duration::from_secs(10), ws.next()).await {
			Ok(Some(Ok(Message::Text(t)))) => return serde_json::from_str(&t).unwrap(),
			Ok(Some(Ok(_))) => continue,
			other => panic!("no JSON frame: {other:?}"),
		}
	}
}

impl Host {
	pub async fn call(&mut self, method: &str, params: Value) -> Value {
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

	pub async fn pair_request(&mut self) -> Value {
		loop {
			let v = next_json(&mut self.desk).await;
			if v["type"] == "event" && v["event"] == "phonePairRequest" {
				return v["payload"].clone();
			}
		}
	}

	/// Opens the listener on loopback and makes a code for a full-control phone.
	pub async fn offer(&mut self) -> (Offer, String) {
		let port = match self.port {
			Some(port) => port,
			None => {
				let status = self.call("phone.listen", json!({"bind":"127.0.0.1","port":0})).await;
				*self.port.insert(status["port"].as_u64().unwrap())
			}
		};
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

pub fn key(seed: u8) -> SoftSigner {
	SoftSigner(SigningKey::from_slice(&[seed; 32]).unwrap())
}

/// Sends one request inside the session and waits for its answer.
pub async fn request(conn: &mut Conn, id: u64, method: &str, params: Value) -> Value {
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
pub async fn pair(host: &mut Host) -> (Paired, Conn) {
	pair_as(host, "Pixel 9", 7).await
}

/// Pairs a phone named `name` with keys `seed` (connection) and `seed + 1`.
pub async fn pair_as(host: &mut Host, name: &str, seed: u8) -> (Paired, Conn) {
	let (offer, offer_id) = host.offer().await;
	let o = offer.clone();
	let n = name.to_string();
	let phone = tokio::spawn(async move { redeem(&o, &n, &key(seed), &key(seed + 1)).await });
	let req = host.pair_request().await;
	assert_eq!(req["deviceName"], name);
	// What the phone shows while it waits is what the desk shows at Allow.
	assert_eq!(req["fingerprint"], fingerprint(&key(seed).public_sec1()).as_str());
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
