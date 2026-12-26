use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        State,
    },
    http::{HeaderValue, Method, StatusCode},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use dashmap::DashMap;
use futures_util::{SinkExt, StreamExt};
use jsonwebtoken::{encode, EncodingKey, Header};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    env,
    net::SocketAddr,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::sync::mpsc;
use tower_http::cors::{Any, CorsLayer};

type Tx = mpsc::UnboundedSender<String>;

#[derive(Clone)]
struct Peer {
    id: String,
    name: String,
    tx: Tx,
}

#[derive(Clone, Default)]
struct AppState {
    rooms: Arc<DashMap<String, DashMap<String, Peer>>>,
    livekit_url: String,
    livekit_key: String,
    livekit_secret: String,
    turn_url: String,
    turn_username: String,
    turn_credential: String,
}

#[derive(Debug, Deserialize)]
struct LiveKitTokenRequest {
    room_name: String,
    identity: String,
    participant_name: Option<String>,
}

#[derive(Debug, Serialize)]
struct LiveKitVideoGrant {
    #[serde(rename = "roomJoin")]
    room_join: bool,
    room: String,
    #[serde(rename = "canPublish")]
    can_publish: bool,
    #[serde(rename = "canSubscribe")]
    can_subscribe: bool,
    #[serde(rename = "canPublishData")]
    can_publish_data: bool,
}

#[derive(Debug, Serialize)]
struct LiveKitClaims {
    iss: String,
    sub: String,
    name: String,
    nbf: usize,
    exp: usize,
    video: LiveKitVideoGrant,
}

fn is_safe_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 80
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn now_unix() -> usize {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as usize
}

async fn health(State(state): State<AppState>) -> impl IntoResponse {
    let peers: usize = state.rooms.iter().map(|r| r.value().len()).sum();
    let livekit_ready = !state.livekit_url.is_empty()
        && !state.livekit_key.is_empty()
        && !state.livekit_secret.is_empty();
    let turn_ready = !state.turn_url.is_empty()
        && !state.turn_username.is_empty()
        && !state.turn_credential.is_empty();

    Json(json!({
        "ok": true,
        "service": "dostify-rtc-rust",
        "engine": "axum-tokio",
        "wsSignaling": true,
        "connectedPeers": peers,
        "livekitConfigured": livekit_ready,
        "turnConfigured": turn_ready
    }))
}

async fn rtc_config(State(state): State<AppState>) -> impl IntoResponse {
    let mut ice_servers = vec![json!({
        "urls": [
            "stun:stun.l.google.com:19302",
            "stun:stun1.l.google.com:19302"
        ]
    })];

    let turn_ready = !state.turn_url.is_empty()
        && !state.turn_username.is_empty()
        && !state.turn_credential.is_empty();

    if turn_ready {
        let urls: Vec<String> = state
            .turn_url
            .split(',')
            .map(|u| u.trim().to_string())
            .filter(|u| !u.is_empty())
            .collect();
        ice_servers.push(json!({
            "urls": urls,
            "username": state.turn_username,
            "credential": state.turn_credential
        }));
    }

    let livekit_ready = !state.livekit_url.is_empty()
        && !state.livekit_key.is_empty()
        && !state.livekit_secret.is_empty();

    Json(json!({
        "ok": true,
        "wsPath": "/ws/rtc",
        "iceServers": ice_servers,
        "turnConfigured": turn_ready,
        "livekitConfigured": livekit_ready,
        "livekitUrl": if livekit_ready { Value::String(state.livekit_url) } else { Value::Null }
    }))
}

async fn livekit_token(
    State(state): State<AppState>,
    Json(req): Json<LiveKitTokenRequest>,
) -> impl IntoResponse {
    if state.livekit_url.is_empty()
        || state.livekit_key.is_empty()
        || state.livekit_secret.is_empty()
    {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "Set LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET." })),
        );
    }
    if !is_safe_id(&req.room_name) || !is_safe_id(&req.identity) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Invalid room_name or identity." })),
        );
    }

    let room = format!("dostify-{}", req.room_name);
    let now = now_unix();
    let claims = LiveKitClaims {
        iss: state.livekit_key.clone(),
        sub: req.identity.clone(),
        name: req
            .participant_name
            .unwrap_or_else(|| "Dostify User".to_string())
            .chars()
            .take(60)
            .collect(),
        nbf: now,
        exp: now + 7200,
        video: LiveKitVideoGrant {
            room_join: true,
            room: room.clone(),
            can_publish: true,
            can_subscribe: true,
            can_publish_data: true,
        },
    };

    match encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(state.livekit_secret.as_bytes()),
    ) {
        Ok(token) => (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "token": token,
                "url": state.livekit_url,
                "roomName": room
            })),
        ),
        Err(_) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "Could not sign LiveKit token." })),
        ),
    }
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_socket(socket, state))
}

fn room_peers_json(state: &AppState, room_id: &str) -> Vec<Value> {
    state
        .rooms
        .get(room_id)
        .map(|room| {
            room.iter()
                .map(|entry| {
                    json!({
                        "peerId": entry.value().id,
                        "name": entry.value().name
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn broadcast(state: &AppState, room_id: &str, exclude_id: &str, payload: &str) {
    if let Some(room) = state.rooms.get(room_id) {
        for entry in room.iter() {
            if entry.key() != exclude_id {
                let _ = entry.value().tx.send(payload.to_string());
            }
        }
    }
}

async fn handle_socket(socket: WebSocket, state: AppState) {
    let (mut sender, mut receiver) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();

    let writer = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if sender.send(Message::Text(msg)).await.is_err() {
                break;
            }
        }
    });

    let mut current_room: Option<String> = None;
    let mut current_peer: Option<String> = None;
    let mut current_name = String::from("Dostify User");

    while let Some(Ok(msg)) = receiver.next().await {
        let Message::Text(text) = msg else { continue };
        let Ok(mut val) = serde_json::from_str::<Value>(&text) else { continue };
        let msg_type = val
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();

        if msg_type == "ping" {
            let _ = tx.send(json!({ "type": "pong", "ts": now_unix() }).to_string());
            continue;
        }

        if msg_type == "join" {
            let room_id = val.get("roomId").and_then(|v| v.as_str()).unwrap_or("");
            let peer_id = val.get("peerId").and_then(|v| v.as_str()).unwrap_or("");
            let name = val
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("Dostify User")
                .chars()
                .take(50)
                .collect::<String>();

            if !is_safe_id(room_id) || !is_safe_id(peer_id) {
                continue;
            }

            if let (Some(old_r), Some(old_p)) = (&current_room, &current_peer) {
                if let Some(r) = state.rooms.get(old_r) {
                    r.remove(old_p);
                }
            }

            let room = state.rooms.entry(room_id.to_string()).or_default();
            room.insert(
                peer_id.to_string(),
                Peer {
                    id: peer_id.to_string(),
                    name: name.clone(),
                    tx: tx.clone(),
                },
            );

            current_room = Some(room_id.to_string());
            current_peer = Some(peer_id.to_string());
            current_name = name.clone();

            let peers = room_peers_json(&state, room_id);
            let _ = tx.send(
                json!({
                    "type": "room-joined",
                    "roomId": room_id,
                    "peerId": peer_id,
                    "peers": peers
                })
                .to_string(),
            );
            broadcast(
                &state,
                room_id,
                peer_id,
                &json!({
                    "type": "peer-joined",
                    "peer": { "peerId": peer_id, "name": name },
                    "peers": peers
                })
                .to_string(),
            );
            continue;
        }

        let (Some(room_id), Some(peer_id)) = (&current_room, &current_peer) else {
            continue;
        };

        let relay = matches!(
            msg_type.as_str(),
            "call-invite"
                | "call-accept"
                | "call-reject"
                | "call-end"
                | "rtc-offer"
                | "rtc-answer"
                | "rtc-ice"
                | "chat-typing"
                | "chat-message"
        );
        if !relay {
            continue;
        }

        if let Some(obj) = val.as_object_mut() {
            obj.insert("from".to_string(), Value::String(peer_id.clone()));
            obj.insert("fromName".to_string(), Value::String(current_name.clone()));
            obj.insert("roomId".to_string(), Value::String(room_id.clone()));
        }

        let encoded = val.to_string();
        if let Some(target_id) = val.get("to").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            if let Some(room) = state.rooms.get(room_id) {
                if let Some(peer) = room.get(target_id) {
                    let _ = peer.tx.send(encoded);
                }
            }
        } else {
            broadcast(&state, room_id, peer_id, &encoded);
        }
    }

    if let (Some(room_id), Some(peer_id)) = (current_room, current_peer) {
        if let Some(room) = state.rooms.get(&room_id) {
            room.remove(&peer_id);
        }
        let peers = room_peers_json(&state, &room_id);
        broadcast(
            &state,
            &room_id,
            &peer_id,
            &json!({
                "type": "peer-left",
                "peerId": peer_id,
                "peers": peers
            })
            .to_string(),
        );
    }

    writer.abort();
}

#[tokio::main]
async fn main() {
    let port: u16 = env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8080);

    let state = AppState {
        rooms: Arc::new(DashMap::new()),
        livekit_url: env::var("LIVEKIT_URL").unwrap_or_default().trim().to_string(),
        livekit_key: env::var("LIVEKIT_API_KEY").unwrap_or_default().trim().to_string(),
        livekit_secret: env::var("LIVEKIT_API_SECRET").unwrap_or_default().trim().to_string(),
        turn_url: env::var("TURN_URL").unwrap_or_default().trim().to_string(),
        turn_username: env::var("TURN_USERNAME").unwrap_or_default().trim().to_string(),
        turn_credential: env::var("TURN_CREDENTIAL").unwrap_or_default().trim().to_string(),
    };

    let allowed_origin = env::var("ALLOWED_ORIGIN").unwrap_or_default();
    let cors = if let Ok(origin) = allowed_origin.parse::<HeaderValue>() {
        CorsLayer::new()
            .allow_origin(origin)
            .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
            .allow_headers(Any)
    } else {
        CorsLayer::new()
            .allow_origin(Any)
            .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
            .allow_headers(Any)
    };

    let app = Router::new()
        .route("/api/health", get(health))
        .route("/api/rtc/config", get(rtc_config))
        .route("/api/livekit/token", post(livekit_token))
        .route("/ws/rtc", get(ws_handler))
        .layer(cors)
        .with_state(state);

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    println!("dostify-rtc-rust listening on http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("bind failed");
    axum::serve(listener, app).await.expect("server failed");
}
