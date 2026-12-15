use rand::{distributions::Alphanumeric, Rng};
use std::net::TcpListener;

/// Allocates an ephemeral free loopback port on `127.0.0.1` so the local Next.js
/// sidecar never collides with user dev servers (e.g. `:3000`).
pub fn allocate_loopback_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .and_then(|listener| listener.local_addr())
        .map(|addr| addr.port())
        .unwrap_or(3000)
}

pub fn default_dev_or_allocated_port() -> u16 {
    if cfg!(debug_assertions) {
        3000
    } else {
        allocate_loopback_port()
    }
}

/// Generates a per-session random IPC token used to authenticate the Chromium
/// extension and local WebView against the loopback sidecar.
#[allow(dead_code)]
pub fn generate_session_token() -> String {
    rand::thread_rng()
        .sample_iter(&Alphanumeric)
        .take(48)
        .map(char::from)
        .collect()
}
