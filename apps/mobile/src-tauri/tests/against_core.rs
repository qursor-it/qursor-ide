//! The phone's side of Locus against a real service core, in-process: a pasted
//! link paired by the desk's Allow, kept in `hosts.json`, signed in to again,
//! and marked "pair again" once the desk revokes it (F52).

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use locus_mobile_lib::phone::Phone;
use qursor_core::server::{self, Config, Server, Service};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

type Ws = WebSocketStream<TcpStream>;

struct Desk {
	_server: Server,
	_dir: tempfile::TempDir,
	ws: Ws,
	next_id: u64,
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

impl Desk {
	async fn start() -> Desk {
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
		let mut ws = tokio_tungstenite::client_async(req, stream).await.unwrap().0;
		let hello = json!({"type":"hello","secret":server.secret,"clientId":"t","clientType":"app",
			"protocolVersion":1,"appVersion":"test","capabilities":[]});
		ws.send(Message::Text(hello.to_string().into())).await.unwrap();
		next_json(&mut ws).await;
		Desk { _server: server, _dir: dir, ws, next_id: 1 }
	}

	async fn call(&mut self, method: &str, params: Value) -> Value {
		self.next_id += 1;
		let id = self.next_id;
		let msg = json!({"type":"request","requestId":id,"method":method,"params":params});
		self.ws.send(Message::Text(msg.to_string().into())).await.unwrap();
		loop {
			let v = next_json(&mut self.ws).await;
			if v["requestId"] == id {
				assert_eq!(v["type"], "response", "{method}: {v}");
				return v["result"].clone();
			}
		}
	}

	async fn pair_request(&mut self) -> Value {
		loop {
			let v = next_json(&mut self.ws).await;
			if v["type"] == "event" && v["event"] == "phonePairRequest" {
				return v["payload"].clone();
			}
		}
	}
}

#[tokio::test(flavor = "multi_thread")]
async fn a_pasted_link_pairs_signs_in_again_and_learns_it_was_revoked() {
	let mut desk = Desk::start().await;
	let status = desk.call("phone.listen", json!({"bind":"127.0.0.1","port":0})).await;
	let port = status["port"].as_u64().unwrap();
	let o = desk
		.call(
			"phone.offer",
			json!({"role":"owner","scopes":["read","device-self"],"hostName":"vps",
				"endpoints":[format!("ws://127.0.0.1:{port}/locus/1")]}),
		)
		.await;
	let link = o["url"].as_str().unwrap().to_string();

	let dir = tempfile::TempDir::new().unwrap();
	let phone = std::sync::Arc::new(Phone::open(dir.path()).unwrap());
	let waiting = {
		let phone = phone.clone();
		tokio::spawn(async move { phone.pair(&link, "Pixel 9").await })
	};
	let req = desk.pair_request().await;
	// The desk sees the development key for what it is, and the same key.
	assert_eq!(req["deviceName"], "Pixel 9 (dev key)");
	assert_eq!(req["fingerprint"], phone.fingerprint().unwrap().as_str());
	desk.call("phone.allow", json!({"offerId": o["offerId"], "allow": true})).await;
	let host = waiting.await.unwrap().expect("paired");
	assert_eq!(host.host_name, "vps");
	assert_eq!(host.scopes, ["read", "device-self"]);
	assert_eq!(host.key_kind, "software");

	// A restart reads the host back and signs in with the kept key.
	let phone = Phone::open(dir.path()).unwrap();
	assert_eq!(phone.hosts(), std::slice::from_ref(&host));
	let (conn, ready) = phone.connect(&host.host_id).await.expect("signs in");
	assert_eq!(ready["device"]["id"], host.device_id.as_str());
	drop(conn);

	desk.call("phone.revoke", json!({"deviceId": host.device_id})).await;
	let err = phone.connect(&host.host_id).await.err().expect("revoked");
	assert!(err.to_string().contains("pair it again"), "{err}");
	assert!(Phone::open(dir.path()).unwrap().hosts()[0].pair_again);
	// Marked: no attempt reaches the host again.
	drop(desk);
	let err = phone.connect(&host.host_id).await.err().expect("still refused");
	assert!(err.to_string().contains("pair it again"), "{err}");
}
