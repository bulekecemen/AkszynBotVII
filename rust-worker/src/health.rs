//! Health check lokal worker: GET http://RUST_BIND_ADDR/health

use tiny_http::{Server, Response};
use std::thread;

pub fn start(bind_addr: &str, db_path: &str, version: &str) {
    let addr = bind_addr.to_string();
    let db = db_path.to_string();
    let version = version.to_string();
    thread::spawn(move || {
        let server = match Server::http(&addr) {
            Ok(s) => s,
            Err(err) => {
                eprintln!("[rust-worker] health server gagal bind {addr}: {err}");
                return;
            }
        };
        println!("[rust-worker] health check di http://{addr}/health");
        for request in server.incoming_requests() {
            let body = serde_json::json!({
                "ok": true,
                "worker": "rust",
                "version": version,
                "db": db,
            })
            .to_string();
            let response = Response::from_string(body).with_header(
                tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).unwrap(),
            );
            let _ = request.respond(response);
        }
    });
}
