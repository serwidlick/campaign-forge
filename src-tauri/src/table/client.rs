//! The player's side: talks to a GM's table server. All networking stays in
//! Rust so the webview never needs network permissions of its own.

use std::path::Path;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use serde_json::Value;
use std::sync::Arc;
use tokio::sync::{Mutex, watch};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream,
    tungstenite::{Message, client::IntoClientRequest},
};

use crate::storage::{Element, ImportKind};

use crate::identity::{DeviceKey, device_label};

use super::proof::{self, HostProof};
use super::server::{Challenge, JoinResponse, TableChange, TableInfo};
use super::share::NoteInput;
use super::share::search::TextMatch;

/// Error text the frontend recognises as "the table closed".
pub const CLOSED_ERROR: &str = "TABLE_CLOSED";

/// Why this device does not sit down by itself at a host it cannot recognise.
const UNPROVEN: &str = "this could not be shown to be the same GM's computer";

/// How long a GM's file upload may take on a slow Wi-Fi.
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(600);

/// A joined table. Cheap to clone; the HTTP client is reference counted.
type Socket = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;
type Reader = futures_util::stream::SplitStream<Socket>;
type Writer = futures_util::stream::SplitSink<Socket, Message>;

#[derive(Clone)]
pub struct Session {
    http: reqwest::Client,
    /// The live socket, split: `next_event` owns the read half while it
    /// waits, and the write half stays free for message commands, so a
    /// device can send while it is listening.
    live: Arc<Mutex<Option<Reader>>>,
    writer: Arc<Mutex<Option<Writer>>>,
    stop: watch::Sender<bool>,
    base: String,
    endpoints: Vec<std::net::SocketAddr>,
    token: String,
    pub info: TableInfo,
    pub address: String,
    pub player_name: String,
    pub player_id: Option<String>,
    pub recognized: bool,
    pub gm: bool,
    /// The host's public key (base64), proven when this device sat down.
    /// Nothing goes to a table by itself unless it proves this key again.
    /// None for an older host, or one whose proof did not hold.
    pub host_key: Option<String>,
}

/// What the frontend keeps about the joined table.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub address: String,
    pub player_name: String,
    pub player_id: Option<String>,
    pub recognized: bool,
    /// This device belongs to a GM: show the GM view, fed from the table.
    pub gm: bool,
    pub info: TableInfo,
}

fn normalise(address: &str) -> String {
    let trimmed = address.trim().trim_end_matches('/');
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        return trimmed.to_owned();
    }
    format!("http://{trimmed}")
}

fn client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(40))
        .connect_timeout(Duration::from_secs(5))
}

async fn describe(resp: reqwest::Response) -> String {
    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return "TABLE_UNAUTHORIZED".to_owned();
    }
    if status == reqwest::StatusCode::GONE {
        return CLOSED_ERROR.to_owned();
    }
    let body: serde_json::Value = resp.json().await.unwrap_or_default();
    body.get("error")
        .and_then(|v| v.as_str())
        .map(str::to_owned)
        .unwrap_or_else(|| format!("the table answered {status}"))
}

fn connection_error(e: reqwest::Error) -> String {
    if e.is_timeout() {
        "the table did not answer in time".to_owned()
    } else if e.is_connect() {
        "could not reach the table (same Wi-Fi? firewall on the GM's machine?)".to_owned()
    } else {
        e.to_string()
    }
}

fn require_live_host(info: &TableInfo) -> Result<(), String> {
    if info.live_protocol.as_deref() == Some(super::server::LIVE_PROTOCOL) {
        return super::require_playback(info.playback_revision);
    }
    Err(
        "Update the GM’s host and your client to compatible WebSocket versions to join this table."
            .into(),
    )
}

/// Asks whoever answers at `base` to prove which table it is. The caller
/// compares the key with the one it knows. `Ok(None)` is an answer that
/// proves nothing: an older host, or a forged or damaged proof. `Err` is no
/// answer at all. Only random bytes are sent.
async fn host_proof(http: &reqwest::Client, base: &str) -> Result<Option<HostProof>, String> {
    let (nonce, text) = proof::new_nonce();
    let resp = http
        .get(format!("{base}/api/host-proof?nonce={text}"))
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(connection_error)?;
    if !resp.status().is_success() {
        return Ok(None);
    }
    let proof: Option<HostProof> = resp.json().await.ok();
    Ok(proof.filter(|proof| proof.signed(&nonce)))
}

/// Why a device did not get a seat.
#[derive(Debug, PartialEq, Eq)]
pub enum NoSeat {
    /// The host could not be reached: worth trying again.
    Unreachable(String),
    /// The host answered, and that was no.
    Refused(String),
}

impl NoSeat {
    fn why(self) -> String {
        match self {
            NoSeat::Unreachable(why) | NoSeat::Refused(why) => why,
        }
    }
}

/// Reads an answer from the host, telling a refusal from silence.
async fn answer<T: serde::de::DeserializeOwned>(
    request: reqwest::RequestBuilder,
) -> Result<T, NoSeat> {
    let unreachable = |e| NoSeat::Unreachable(connection_error(e));
    let resp = request.send().await.map_err(unreachable)?;
    if !resp.status().is_success() {
        return Err(NoSeat::Refused(describe(resp).await));
    }
    resp.json().await.map_err(unreachable)
}

/// Asks for a seat, proving `key` by signing the nonce the table hands out.
pub(super) async fn take_seat(
    http: &reqwest::Client,
    base: &str,
    key: &DeviceKey,
    name: &str,
    code: Option<&str>,
    rejoin: bool,
) -> Result<JoinResponse, NoSeat> {
    let challenge: Challenge = answer(http.get(format!("{base}/api/challenge"))).await?;
    let device = serde_json::json!({
        "publicKey": key.public_key_b64(),
        "label": device_label(),
        "nonce": challenge.nonce,
        "signature": key.sign_b64(challenge.nonce.as_bytes()),
    });
    let joined: JoinResponse = answer(http.post(format!("{base}/api/join")).json(
        &serde_json::json!({
            "liveProtocol": super::server::LIVE_PROTOCOL,
            "playbackRevision": super::PLAYBACK_REVISION,
            "mapFogV1":true,
            "theoriesV1":true,
            "safetyV1": true,
            "name": name,
            "code": code,
            "device": device,
            "rejoin": rejoin,
        }),
    ))
    .await?;
    require_live_host(&joined.info).map_err(NoSeat::Refused)?;
    Ok(joined)
}

impl Session {
    pub async fn join(
        address: &str,
        player_name: &str,
        code: Option<&str>,
        endpoints: Vec<std::net::SocketAddr>,
    ) -> Result<Session, String> {
        Self::join_with(
            DeviceKey::load_or_create,
            address,
            player_name,
            code,
            endpoints,
        )
        .await
    }

    /// `key` is only read once the host is known to be one we can join.
    pub(super) async fn join_with(
        key: impl FnOnce() -> Result<DeviceKey, String>,
        address: &str,
        player_name: &str,
        code: Option<&str>,
        endpoints: Vec<std::net::SocketAddr>,
    ) -> Result<Session, String> {
        let base = normalise(address);
        let mut builder = client_builder();
        if !endpoints.is_empty() {
            let url = reqwest::Url::parse(&base).map_err(|e| e.to_string())?;
            let host = url.host_str().ok_or("missing table host")?;
            // Resolving here would let an untrusted TXT hostname redirect the join.
            builder = builder.no_proxy().resolve_to_addrs(host, &endpoints);
        }
        let http = builder.build().map_err(|e| e.to_string())?;

        // Check the host before signing a challenge or creating a seat.
        let response = http
            .get(format!("{base}/api/table"))
            .send()
            .await
            .map_err(connection_error)?;
        if !response.status().is_success() {
            return Err(describe(response).await);
        }
        let host: TableInfo = response.json().await.map_err(|e| e.to_string())?;
        require_live_host(&host)?;
        // Who this is, to know them again after a restart. Joining does not
        // depend on it: the person has just chosen this address.
        let proven = match host.run {
            Some(_) => host_proof(&http, &base).await.unwrap_or(None),
            None => None,
        };

        let key = key()?;
        let joined = take_seat(&http, &base, &key, player_name, code, false)
            .await
            .map_err(NoSeat::why)?;
        let host_key = proven
            .filter(|p| {
                Some(&p.run) == joined.info.run.as_ref()
                    && Some(&p.table) == joined.info.table.as_ref()
            })
            .map(|p| p.public_key);
        Ok(Session {
            host_key,
            http,
            live: Arc::default(),
            writer: Arc::default(),
            stop: watch::channel(false).0,
            base,
            endpoints,
            token: joined.token,
            info: joined.info,
            address: address.trim().to_owned(),
            player_name: joined.name,
            player_id: joined.player_id,
            recognized: joined.recognized,
            gm: joined.gm,
        })
    }

    /// What this address says about itself now.
    pub async fn host_info(&self) -> Result<TableInfo, String> {
        answer(self.http.get(format!("{}/api/table", self.base)))
            .await
            .map_err(NoSeat::why)
    }

    /// Sits down again at a table that was started again, as whoever the
    /// host says this device is now. Nothing about this device is sent
    /// until the host has proved the key it had when this session began.
    pub async fn rejoin(&self) -> Result<Session, NoSeat> {
        let key = DeviceKey::load_or_create().map_err(NoSeat::Refused)?;
        self.rejoin_with(&key).await
    }

    pub(super) async fn rejoin_with(&self, key: &DeviceKey) -> Result<Session, NoSeat> {
        let (Some(host), Some(table)) = (&self.host_key, &self.info.table) else {
            return Err(NoSeat::Refused(UNPROVEN.to_owned()));
        };
        let proof = host_proof(&self.http, &self.base)
            .await
            .map_err(NoSeat::Unreachable)?
            .filter(|proof| proof.is_from(host, table))
            .filter(|proof| Some(&proof.run) != self.info.run.as_ref())
            .ok_or_else(|| NoSeat::Refused(UNPROVEN.to_owned()))?;
        // An update may have come with the restart. Find out before taking
        // a seat this app could not use.
        let info: TableInfo = answer(self.http.get(format!("{}/api/table", self.base))).await?;
        require_live_host(&info).map_err(NoSeat::Refused)?;
        let joined = take_seat(&self.http, &self.base, key, &self.player_name, None, true).await?;
        if joined.info.run.as_ref() != Some(&proof.run) || joined.info.table.as_ref() != Some(table)
        {
            // Started yet again in between: the next try sees the new run.
            return Err(NoSeat::Unreachable("the table was restarted".to_owned()));
        }
        Ok(Session {
            http: self.http.clone(),
            live: Arc::default(),
            writer: Arc::default(),
            stop: watch::channel(false).0,
            base: self.base.clone(),
            endpoints: self.endpoints.clone(),
            token: joined.token,
            info: joined.info,
            address: self.address.clone(),
            player_name: joined.name,
            player_id: joined.player_id,
            recognized: joined.recognized,
            gm: joined.gm,
            host_key: self.host_key.clone(),
        })
    }

    pub fn same_seat(&self, other: &Session) -> bool {
        self.token == other.token
    }

    /// Whether both dial the same address.
    pub fn same_place(&self, other: &Session) -> bool {
        self.base == other.base && self.endpoints == other.endpoints
    }

    /// Whether the live socket is up. One being set up or written to counts.
    pub fn is_live(&self) -> bool {
        self.writer.try_lock().map_or(true, |w| w.is_some())
    }

    /// The table's ID, when its host proved a key to know it by.
    pub fn provable_table(&self) -> Option<String> {
        self.host_key.as_ref().and(self.info.table.clone())
    }

    pub fn port(&self) -> Option<u16> {
        reqwest::Url::parse(&self.base)
            .ok()?
            .port_or_known_default()
    }

    /// Base URL, shown address and dialled endpoints for this table at
    /// `endpoint`. One with a certificate keeps its name, which the
    /// certificate is checked against, and never falls back to HTTP.
    fn place_at(
        &self,
        endpoint: std::net::SocketAddr,
    ) -> (String, String, Vec<std::net::SocketAddr>) {
        if self.base.starts_with("https://") {
            (self.base.clone(), self.address.clone(), vec![endpoint])
        } else {
            let address = endpoint.to_string();
            (format!("http://{address}"), address, Vec::new())
        }
    }

    /// This seat at `endpoint`, once whoever answers there has proved to be
    /// the host of this table. Until then it is sent only random bytes. The
    /// host may have been restarted too: it then refuses the seat, and
    /// [`Session::rejoin`] asks for a new one.
    pub async fn at(&self, endpoint: std::net::SocketAddr) -> Option<Session> {
        let (key, table) = (self.host_key.as_ref()?, self.info.table.as_ref()?);
        let (base, address, endpoints) = self.place_at(endpoint);
        if base == self.base && endpoints == self.endpoints {
            return None;
        }
        let mut builder = client_builder().no_proxy();
        if !endpoints.is_empty() {
            let url = reqwest::Url::parse(&base).ok()?;
            builder = builder.resolve_to_addrs(url.host_str()?, &endpoints);
        }
        let http = builder.build().ok()?;
        host_proof(&http, &base)
            .await
            .ok()
            .flatten()
            .filter(|proof| proof.is_from(key, table))?;
        Some(Session {
            http,
            live: Arc::default(),
            writer: Arc::default(),
            stop: watch::channel(false).0,
            base,
            endpoints,
            address,
            ..self.clone()
        })
    }

    pub fn disconnect(&self) {
        self.stop.send_replace(true);
    }

    /// A reloaded webview needs a snapshot even when Rust still owns its old reader.
    pub fn restart_reader(&mut self) {
        self.disconnect();
        self.stop = watch::channel(false).0;
        self.live = Arc::default();
        self.writer = Arc::default();
    }

    /// Sends one message command on the live socket. Fails while there is
    /// no socket (between reconnects); the page keeps the command and
    /// resends it once the next socket's snapshot is in.
    pub async fn send_live(&self, command: &Value) -> Result<(), String> {
        let text = command.to_string();
        if text.len() > 8 * 1024 {
            return Err("message too long".into());
        }
        let mut writer = self.writer.lock().await;
        let sink = writer.as_mut().ok_or("not connected to the table")?;
        tokio::time::timeout(
            Duration::from_secs(5),
            sink.send(Message::Text(text.into())),
        )
        .await
        .map_err(|_| "the table did not take the message in time")?
        .map_err(|e| e.to_string())
    }

    pub fn summary(&self) -> SessionInfo {
        SessionInfo {
            address: self.address.clone(),
            player_name: self.player_name.clone(),
            player_id: self.player_id.clone(),
            recognized: self.recognized,
            gm: self.gm,
            info: self.info.clone(),
        }
    }

    fn get(&self, path: &str) -> reqwest::RequestBuilder {
        self.http
            .get(format!("{}{}", self.base, path))
            .bearer_auth(&self.token)
    }

    pub async fn element(&self, id: &str) -> Result<Option<Element>, String> {
        let resp = self
            .get(&format!("/api/elements/{id}"))
            .send()
            .await
            .map_err(connection_error)?;
        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !resp.status().is_success() {
            return Err(describe(resp).await);
        }
        resp.json().await.map(Some).map_err(|e| e.to_string())
    }

    /// Shared pages with these words in their text. Only for a host whose
    /// `TableInfo` says it can.
    pub async fn search(&self, query: &str) -> Result<Vec<TextMatch>, String> {
        let resp = self
            .http
            .post(format!("{}/api/search", self.base))
            .bearer_auth(&self.token)
            .json(&serde_json::json!({ "query": query }))
            .send()
            .await
            .map_err(connection_error)?;
        if !resp.status().is_success() {
            return Err(describe(resp).await);
        }
        resp.json().await.map_err(|e| e.to_string())
    }

    pub async fn asset(&self, path: &str) -> Result<Vec<u8>, String> {
        Self::download(self.get(&format!("/api/assets/{path}"))).await
    }

    async fn download(request: reqwest::RequestBuilder) -> Result<Vec<u8>, String> {
        let resp = request.send().await.map_err(connection_error)?;
        if !resp.status().is_success() {
            return Err(describe(resp).await);
        }
        resp.bytes()
            .await
            .map(|b| b.to_vec())
            .map_err(|e| e.to_string())
    }

    /// Saves the sheet of the character the GM assigned to this player.
    pub async fn update_sheet(
        &self,
        id: &str,
        sheet: serde_json::Value,
        base_version: &str,
        patch: bool,
    ) -> Result<Element, String> {
        let method = if patch {
            reqwest::Method::PATCH
        } else {
            reqwest::Method::PUT
        };
        let resp = self
            .http
            .request(method, format!("{}/api/elements/{id}/sheet", self.base))
            .bearer_auth(&self.token)
            .header("x-base-version", base_version)
            .json(&sheet)
            .send()
            .await
            .map_err(connection_error)?;
        // A v1 patch sent as a legacy replacement would erase the sheet on
        // an old host. Leave the draft with the caller and require an upgrade.
        if patch && resp.status() == reqwest::StatusCode::METHOD_NOT_ALLOWED {
            return Err("Update the GM's copy of Campaign Forge before saving sheet edits.".into());
        }
        if !resp.status().is_success() {
            return Err(describe(resp).await);
        }
        resp.json().await.map_err(|e| e.to_string())
    }

    /// Moves this player's own token to a cell of the battle map.
    pub async fn move_token(
        &self,
        encounter: &str,
        combatant: &str,
        cell: [i64; 2],
    ) -> Result<(), String> {
        let resp = self
            .http
            .put(format!(
                "{}/api/encounters/{encounter}/tokens/{combatant}",
                self.base
            ))
            .bearer_auth(&self.token)
            .json(&serde_json::json!({ "cell": cell }))
            .send()
            .await
            .map_err(connection_error)?;
        if !resp.status().is_success() {
            return Err(describe(resp).await);
        }
        Ok(())
    }

    // ---- Notes ------------------------------------------------------------

    /// Sends a JSON body and reads the element the table answers with.
    async fn send_element(
        &self,
        req: reqwest::RequestBuilder,
        input: &NoteInput,
    ) -> Result<Element, String> {
        let resp = req
            .bearer_auth(&self.token)
            .json(input)
            .send()
            .await
            .map_err(connection_error)?;
        if !resp.status().is_success() {
            return Err(describe(resp).await);
        }
        resp.json().await.map_err(|e| e.to_string())
    }

    /// Writes a new note into the GM's campaign folder, by this player.
    pub async fn create_note(&self, input: &NoteInput) -> Result<Element, String> {
        self.send_element(self.http.post(format!("{}/api/notes", self.base)), input)
            .await
    }

    /// Changes a note this player wrote.
    pub async fn update_note(&self, id: &str, input: &NoteInput) -> Result<Element, String> {
        self.send_element(
            self.http.put(format!("{}/api/notes/{id}", self.base)),
            input,
        )
        .await
    }

    /// Takes something from the party stash.
    pub async fn claim_stash(
        &self,
        claim: &serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        self.post_stash("api/stash/claims", Some(claim)).await
    }

    /// Puts back what this player took, or withdraws their request.
    pub async fn return_stash(&self, claim: &str) -> Result<serde_json::Value, String> {
        // Only an ID goes into the address.
        if !crate::storage::looks_like_uuid(claim) {
            return Err("That isn't in the party stash any more.".into());
        }
        self.post_stash(&format!("api/stash/claims/{claim}/return"), None)
            .await
    }

    async fn post_stash(
        &self,
        path: &str,
        body: Option<&serde_json::Value>,
    ) -> Result<serde_json::Value, String> {
        let mut req = self
            .http
            .post(format!("{}/{path}", self.base))
            .bearer_auth(&self.token);
        if let Some(body) = body {
            req = req.json(body);
        }
        let resp = req.send().await.map_err(connection_error)?;
        if !resp.status().is_success() {
            return Err(describe(resp).await);
        }
        resp.json().await.map_err(|e| e.to_string())
    }

    /// Deletes a note this player wrote.
    pub async fn delete_note(&self, id: &str) -> Result<(), String> {
        let resp = self
            .http
            .delete(format!("{}/api/notes/{id}", self.base))
            .bearer_auth(&self.token)
            .send()
            .await
            .map_err(connection_error)?;
        if !resp.status().is_success() {
            return Err(describe(resp).await);
        }
        Ok(())
    }

    /// Starts the theory board, or makes one edit to it. What the host
    /// answers is passed on with its status, so the window can tell a
    /// refusal from an answer that got lost and is worth asking for again.
    pub async fn theories(&self, edit: Option<(&str, &Value)>) -> Result<Value, String> {
        let mut url = reqwest::Url::parse(&format!("{}/api/theories", self.base))
            .map_err(|e| e.to_string())?;
        if let Some((board, _)) = edit
            && let Ok(mut path) = url.path_segments_mut()
        {
            path.push(board).push("edits");
        }
        let mut request = self.http.post(url).bearer_auth(&self.token);
        if let Some((_, edit)) = edit {
            request = request.json(edit);
        }
        let response = request.send().await.map_err(connection_error)?;
        let status = response.status().as_u16();
        let body: Value = response.json().await.unwrap_or_default();
        Ok(serde_json::json!({ "status": status, "body": body }))
    }

    /// Tells the host this device's user went idle, or came back.
    pub async fn report_presence(&self, away: bool) -> Result<(), String> {
        let resp = self
            .http
            .post(format!("{}/api/presence", self.base))
            .bearer_auth(&self.token)
            .json(&serde_json::json!({ "away": away }))
            .send()
            .await
            .map_err(connection_error)?;
        if !resp.status().is_success() {
            return Err(describe(resp).await);
        }
        Ok(())
    }

    // ---- A GM's device ----------------------------------------------------

    /// Runs a storage or table command on the hosting machine and returns
    /// its result as JSON. Only answered when the GM made this player a GM.
    pub async fn gm_call(&self, command: &str, args: Value) -> Result<Value, String> {
        let resp = self
            .http
            .post(format!("{}/api/gm/call", self.base))
            .bearer_auth(&self.token)
            .json(&serde_json::json!({ "command": command, "args": args }))
            .send()
            .await
            .map_err(connection_error)?;
        if !resp.status().is_success() {
            return Err(describe(resp).await);
        }
        resp.json().await.map_err(|e| e.to_string())
    }

    /// Any asset of the hosted campaign.
    pub async fn gm_asset(&self, path: &str) -> Result<Vec<u8>, String> {
        Self::download(self.get(&format!("/api/gm/assets/{path}"))).await
    }

    pub async fn watch_asset(&self, input: &Value) -> Result<Vec<u8>, String> {
        let mut response = self
            .http
            .post(format!(
                "{}/api/gm/v{}/screen-asset",
                self.base,
                super::PLAYBACK_REVISION
            ))
            .bearer_auth(&self.token)
            .json(input)
            .send()
            .await
            .map_err(connection_error)?;
        if !response.status().is_success() {
            return Err(describe(response).await);
        }
        // The largest permitted resource is the host's 10 MiB PNG.
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(connection_error)? {
            if bytes.len() + chunk.len() > 10 * 1024 * 1024 {
                return Err("The display asset is too large.".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }

    pub async fn gm_preview_asset(
        &self,
        path: &str,
        player_id: Option<&str>,
    ) -> Result<Vec<u8>, String> {
        Self::download(
            self.http
                .post(format!("{}/api/gm/preview-asset", self.base))
                .bearer_auth(&self.token)
                .json(&serde_json::json!({ "path": path, "playerId": player_id })),
        )
        .await
    }

    /// Reads a file on this machine and imports it into the hosted
    /// campaign: `kind` is `map` or `image` (for element `id`) or `document`.
    pub async fn gm_import(
        &self,
        kind: &str,
        id: Option<&str>,
        source: &str,
    ) -> Result<Value, String> {
        let path = Path::new(source).to_path_buf();
        let name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_owned();
        let asset = if kind == "document" {
            ImportKind::Document
        } else {
            ImportKind::Image
        };
        let read = tauri::async_runtime::spawn_blocking(move || {
            asset.read(&path).map_err(|err| err.to_string())
        });
        let bytes = read
            .await
            .map_err(|e| format!("reading was interrupted: {e}"))??;
        let mut query: Vec<(&str, &str)> = vec![("name", &name)];
        if let Some(id) = id {
            query.push(("id", id));
        }
        let resp = self
            .http
            .post(format!("{}/api/gm/upload/{kind}", self.base))
            .bearer_auth(&self.token)
            .query(&query)
            .timeout(UPLOAD_TIMEOUT)
            .body(bytes)
            .send()
            .await
            .map_err(connection_error)?;
        if !resp.status().is_success() {
            return Err(describe(resp).await);
        }
        resp.json().await.map_err(|e| e.to_string())
    }

    async fn connect_live(&self) -> Result<Socket, String> {
        let socket_url = match self.base.split_once("://") {
            Some(("http", address)) => format!("ws://{address}/api/live"),
            Some(("https", address)) => format!("wss://{address}/api/live"),
            _ => return Err("unsupported table URL".into()),
        };
        let response = self
            .http
            .post(format!("{}/api/live/ticket", self.base))
            .bearer_auth(&self.token)
            .send()
            .await
            .map_err(connection_error)?;
        if !response.status().is_success() {
            return Err(describe(response).await);
        }
        #[derive(serde::Deserialize)]
        struct Ticket {
            ticket: String,
        }
        let ticket: Ticket = response.json().await.map_err(|e| e.to_string())?;
        let mut request = socket_url
            .into_client_request()
            .map_err(|e| e.to_string())?;
        request.headers_mut().insert(
            "sec-websocket-protocol",
            super::server::LIVE_PROTOCOL
                .parse()
                .expect("static protocol"),
        );
        let (mut socket, response) = if self.endpoints.is_empty() {
            tokio_tungstenite::connect_async(request).await
        } else {
            let tcp = tokio::net::TcpStream::connect(&self.endpoints[..])
                .await
                .map_err(|e| e.to_string())?;
            tokio_tungstenite::client_async_tls(request, tcp).await
        }
        .map_err(|e| e.to_string())?;
        if response
            .headers()
            .get("sec-websocket-protocol")
            .and_then(|v| v.to_str().ok())
            != Some(super::server::LIVE_PROTOCOL)
        {
            return Err("unsupported table protocol".into());
        }
        let hello = serde_json::json!({ "ticket": ticket.ticket, "player": cfg!(any(target_os="android", target_os="ios")) });
        socket
            .send(Message::Text(hello.to_string().into()))
            .await
            .map_err(|e| e.to_string())?;
        Ok(socket)
    }

    pub async fn next_event(&self) -> Result<TableChange, String> {
        let mut stop = self.stop.subscribe();
        if *stop.borrow() {
            return Err(CLOSED_ERROR.into());
        }
        let mut guard = self.live.lock().await;
        let result = tokio::select! {
            _ = stop.changed() => Err(CLOSED_ERROR.into()),
            result = async {
                // Taking the socket also drops it on any error or cancelled read.
                let mut reader = match guard.take() {
                    Some(r) => r,
                    None => {
                        let socket = tokio::time::timeout(Duration::from_secs(15), self.connect_live()).await.map_err(|_| "table connection timed out")??;
                        let (writer, reader) = socket.split();
                        *self.writer.lock().await = Some(writer);
                        reader
                    }
                };
                loop {
                    match tokio::time::timeout(Duration::from_secs(55), reader.next()).await
                        .map_err(|_| "table connection timed out")?.transpose().map_err(|e| e.to_string())? {
                        Some(Message::Text(text)) if text == "heartbeat" => {}
                        Some(Message::Text(text)) => {
                            let change = serde_json::from_str(&text).map_err(|e| e.to_string())?;
                            *guard = Some(reader);
                            return Ok(change);
                        }
                        // The pong is queued by the read; flushing the write
                        // half sends it.
                        Some(Message::Ping(_)) => {
                            if let Some(writer) = self.writer.lock().await.as_mut() {
                                writer.flush().await.map_err(|e| e.to_string())?;
                            }
                        }
                        _ => return Err("table disconnected".into()),
                    }
                }
            } => result,
        };
        // A read that failed or was stopped took the socket with it: drop
        // the write half too, so a send fails rather than vanishing.
        if result.is_err() {
            *self.writer.lock().await = None;
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A table whose live socket answers each command with a frame naming
    /// it, so a send can be seen to arrive while `next_event` is waiting.
    async fn echo_table() -> (String, tokio::task::JoinHandle<()>) {
        use axum::extract::ws::{Message as WsMessage, WebSocketUpgrade};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let server = axum::Router::new()
            .route(
                "/api/live/ticket",
                axum::routing::post(|| async { axum::Json(serde_json::json!({"ticket": "t"})) }),
            )
            .route(
                "/api/live",
                axum::routing::get(|ws: WebSocketUpgrade| async move {
                    ws.protocols([super::super::server::LIVE_PROTOCOL])
                        .on_upgrade(|mut socket| async move {
                            // The hello, then each command echoed back.
                            let _ = socket.recv().await;
                            while let Some(Ok(WsMessage::Text(text))) = socket.recv().await {
                                let command: Value = serde_json::from_str(&text).unwrap();
                                let frame = serde_json::json!({
                                    "version": 1,
                                    "acks": [{"clientId": command["clientId"]}],
                                });
                                let _ =
                                    socket.send(WsMessage::Text(frame.to_string().into())).await;
                            }
                        })
                }),
            );
        let task = tokio::spawn(async move {
            axum::serve(listener, server).await.unwrap();
        });
        (address, task)
    }

    fn session(address: &str) -> Session {
        Session {
            http: reqwest::Client::new(),
            live: Arc::default(),
            writer: Arc::default(),
            stop: watch::channel(false).0,
            base: format!("http://{address}"),
            endpoints: Vec::new(),
            token: "token".into(),
            info: TableInfo {
                playback_revision: Some(super::super::PLAYBACK_REVISION),
                map_fog_v1: false,
                secrets_v1: true,
                relations_v1: false,
                quest_status_v1: false,
                party_stash_v1: false,
                search_v1: false,
                live_protocol: None,
                name: "Echo".into(),
                system: None,
                calendar: None,
                version: 1,
                players: Vec::new(),
                open: false,
                run: None,
                table: None,
            },
            host_key: None,
            address: address.into(),
            player_name: "Mira".into(),
            player_id: None,
            recognized: false,
            gm: false,
        }
    }

    #[test]
    fn a_certificate_table_keeps_its_name_at_another_address() {
        let there = "172.20.10.2:47530".parse().unwrap();
        let mut seat = session("192.168.1.20:47530");
        assert_eq!(seat.port(), Some(47530));
        let (base, address, endpoints) = seat.place_at(there);
        assert_eq!(base, "http://172.20.10.2:47530");
        assert_eq!(address, "172.20.10.2:47530");
        assert!(endpoints.is_empty());
        seat.base = "https://gm.example:47530".into();
        seat.address = seat.base.clone();
        let (base, address, endpoints) = seat.place_at(there);
        assert_eq!(base, "https://gm.example:47530");
        assert_eq!(address, base);
        assert_eq!(endpoints, [there]);
    }

    #[tokio::test]
    async fn a_device_can_send_while_it_is_listening() {
        let (address, task) = echo_table().await;
        let session = session(&address);
        // Not connected yet: nothing to send on.
        assert!(
            session
                .send_live(&serde_json::json!({"t": "x"}))
                .await
                .is_err()
        );
        let listening = tokio::spawn({
            let session = session.clone();
            async move { session.next_event().await }
        });
        // Once the reader has connected (and is waiting on a quiet table),
        // a command goes out and its answer is what the reader gets.
        let sent = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                if session
                    .send_live(&serde_json::json!({"t": "send", "clientId": "m1"}))
                    .await
                    .is_ok()
                {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
        assert!(sent.is_ok(), "the command never went out");
        let change = tokio::time::timeout(Duration::from_secs(10), listening)
            .await
            .expect("the reader got an answer")
            .unwrap()
            .unwrap();
        assert_eq!(change.acks.unwrap()[0].client_id, "m1");
        task.abort();
    }

    #[tokio::test]
    async fn a_host_with_current_player_sockets_still_needs_current_playback() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let server = axum::Router::new().route(
            "/api/table",
            axum::routing::get(|| async {
                axum::Json(serde_json::json!({"name":"Old playback","version":1,
                    "liveProtocol":crate::table::server::LIVE_PROTOCOL}))
            }),
        );
        let task = tokio::spawn(async move { axum::serve(listener, server).await.unwrap() });
        let result = Session::join(&address, "Mira", None, Vec::new()).await;
        assert!(matches!(result, Err(message) if message == crate::table::PLAYBACK_UPDATE));
        task.abort();
    }

    #[tokio::test]
    async fn sheet_patch_never_falls_back_to_replacing_an_older_hosts_sheet() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let seen = Arc::new(AtomicBool::new(false));
        let writes = seen.clone();
        let server = axum::Router::new().route(
            "/api/elements/{id}/sheet",
            axum::routing::put(move || async move {
                writes.store(true, Ordering::SeqCst);
            }),
        );
        let task = tokio::spawn(async move { axum::serve(listener, server).await.unwrap() });
        let patch = serde_json::json!({"version":1,"changes":[{"path":["level"],"value":3}]});
        let result = session(&address)
            .update_sheet("ash", patch, "version", true)
            .await;
        assert!(matches!(result, Err(message) if message.contains("Update the GM")));
        assert!(!seen.load(Ordering::SeqCst));
        task.abort();
    }

    #[tokio::test]
    async fn an_older_host_returns_upgrade_guidance_before_joining() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap().to_string();
        let server = axum::Router::new().route(
            "/api/table",
            axum::routing::get(|| async {
                axum::Json(serde_json::json!({"name":"Old table","version":1}))
            }),
        );
        let task = tokio::spawn(async move {
            axum::serve(listener, server).await.unwrap();
        });
        let result = Session::join(&address, "Mira", Some("123456"), Vec::new()).await;
        assert!(matches!(result, Err(message) if message.contains("Update the GM")));
        // An unresolvable certificate name still reaches the discovered endpoint.
        let endpoint: std::net::SocketAddr = address.parse().unwrap();
        let alias = format!("http://table.invalid:{}", endpoint.port());
        let discovered = Session::join(&alias, "Mira", None, vec![endpoint]).await;
        assert!(matches!(discovered, Err(message) if message.contains("Update the GM")));
        task.abort();
    }
}
