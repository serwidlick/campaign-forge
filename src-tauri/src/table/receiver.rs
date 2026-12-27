//! Installed screen client. Only fixed screen API requests cross the LAN.
//! The renderer and its short-lived display token stay in the local webview.

use std::{
    net::SocketAddr,
    sync::Mutex,
    time::{Duration, Instant},
};

use reqwest::{Client, Url, header};
use serde::Deserialize;
use serde_json::Value;
use tokio::sync::Semaphore;

use super::sound_timing::{CLIP_MS, LEAD_MS};
use super::{CommandResult, lock};

const ADDRESS_ERROR: &str = "Enter the table address or the screen URL shown by the GM.";
const TRANSPORT_ERROR: &str = "Could not reach the table. Check the address and network.";
const SIZE_ERROR: &str = "The screen response was too large.";
const REQUEST_ERROR: &str = "Invalid screen request.";
const SEGMENT_ERROR: &str = "Invalid sound test segment.";
const SEGMENT_BUSY: &str = "Too many pending sound test requests. Try again in a moment.";
const MAX_SEGMENT: usize = 64 * 1024;
const MAX_MEDIA: usize = 2 * 1024 * 1024;
const MAX_MANIFEST: usize = 4 * 1024 * 1024;
const MEDIA_ERROR: &str = "Invalid playback segment.";
const MAX_TRANSFERS: usize = 4;
const MAX_VISUAL_TRANSFERS: usize = 2;
const MAX_PNG: usize = 10 * 1024 * 1024;
// A 64 KiB handout can expand when escaped as JSON.
const MAX_JSON: usize = 512 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Preflight,
    Pair,
    Poll,
    Frame,
    Question,
    Segment,
    Media,
}

/// Retain one connection pool, never the code, token or presentation.
pub(super) struct Receiver {
    connection: Mutex<Option<Connection>>,
    transfers: Semaphore,
    images: Semaphore,
}

impl Default for Receiver {
    fn default() -> Self {
        Self {
            connection: Mutex::new(None),
            transfers: Semaphore::new(MAX_TRANSFERS),
            images: Semaphore::new(MAX_VISUAL_TRANSFERS),
        }
    }
}

struct Connection {
    origin: Url,
    endpoints: Vec<SocketAddr>,
    http: Client,
}

fn table_url(address: &str, endpoints: &[SocketAddr]) -> CommandResult<Url> {
    let address = address.trim();
    let (scheme, rest) = address.split_once("://").unwrap_or(("http", address));
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let authority = rest.strip_suffix("/screen").unwrap_or(rest);
    // Validate the authority before URL parsing could normalize credentials
    // or dot segments away. The caller never chooses a request path.
    if !(scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
        || authority.is_empty()
        || !authority
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-:[]".contains(&b))
    {
        return Err(ADDRESS_ERROR.into());
    }
    let url = Url::parse(&format!("{scheme}://{authority}")).map_err(|_| ADDRESS_ERROR)?;
    let port = url.port_or_known_default().ok_or(ADDRESS_ERROR)?;
    let host = url.host_str().ok_or(ADDRESS_ERROR)?;
    if port == 0 || endpoints.iter().any(|addr| addr.port() != port) {
        return Err(ADDRESS_ERROR.into());
    }
    // An IP literal bypasses reqwest's DNS overrides. For a discovered
    // table it must itself be one of the resolved service endpoints.
    if !endpoints.is_empty()
        && let Ok(ip) = host.trim_matches(['[', ']']).parse::<std::net::IpAddr>()
        && !endpoints.iter().any(|addr| addr.ip() == ip)
    {
        return Err(ADDRESS_ERROR.into());
    }
    Ok(url)
}

impl Receiver {
    fn client(&self, origin: &Url, endpoints: &[SocketAddr]) -> CommandResult<Client> {
        let mut cached = lock(&self.connection)?;
        if let Some(connection) = &*cached
            && connection.origin == *origin
            && connection.endpoints == endpoints
        {
            return Ok(connection.http.clone());
        }
        let mut builder = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(7));
        if !endpoints.is_empty() {
            // Keep the HTTPS certificate name but dial only the discovered IPs.
            builder = builder.resolve_to_addrs(origin.host_str().ok_or(ADDRESS_ERROR)?, endpoints);
        }
        let http = builder.build().map_err(|_| TRANSPORT_ERROR)?;
        *cached = Some(Connection {
            origin: origin.clone(),
            endpoints: endpoints.to_vec(),
            http: http.clone(),
        });
        Ok(http)
    }

    pub(super) async fn request(
        &self,
        address: &str,
        endpoints: &[SocketAddr],
        action: Action,
        body: Value,
        token: Option<&str>,
    ) -> CommandResult<Vec<u8>> {
        let mut url = table_url(address, endpoints)?;
        if !body.is_object() {
            return Err(REQUEST_ERROR.into());
        }
        let bytes = serde_json::to_vec(&body).map_err(|_| REQUEST_ERROR)?;
        if bytes.len() > 1024 {
            return Err(REQUEST_ERROR.into());
        }
        // An aborted webview request may still be downloading in Rust.
        // Bound these separately so they never queue up a control poll.
        let _transfer = match action {
            // Native transfers can outlive a cancelled webview request.
            // A full image queue must never block the base frame or media.
            Action::Frame if body.get("visualSeq").is_some() => Some(
                tokio::time::timeout(Duration::from_secs(2), self.images.acquire())
                    .await
                    .map_err(|_| TRANSPORT_ERROR)?
                    .map_err(|_| TRANSPORT_ERROR)?,
            ),
            Action::Segment => Some(self.transfers.try_acquire().map_err(|_| SEGMENT_BUSY)?),
            // A cancelled request may still own a slot until reqwest exits.
            // Allow a short handover without holding up poll or Blank.
            Action::Media => Some(
                tokio::time::timeout(Duration::from_secs(2), self.transfers.acquire())
                    .await
                    .map_err(|_| MEDIA_ERROR)?
                    .map_err(|_| MEDIA_ERROR)?,
            ),
            _ => None,
        };
        let http = self.client(&url, endpoints)?;
        let origin = url.origin().ascii_serialization();
        let endpoint = match action {
            Action::Preflight => "preflight",
            Action::Pair => "pair",
            Action::Poll => "poll",
            Action::Frame => "frame",
            Action::Question => "question",
            Action::Segment => "segment",
            Action::Media => "media",
        };
        url.set_path(&format!(
            "/api/screen/v{}/{endpoint}",
            super::PLAYBACK_REVISION
        ));
        let mut request = http
            .post(url)
            .header(header::ORIGIN, origin)
            .header(header::CONTENT_TYPE, "application/json")
            .body(bytes);
        if !matches!(action, Action::Preflight | Action::Pair) {
            let token = token
                .filter(|t| !t.is_empty() && t.len() <= 256)
                .ok_or("Missing screen approval.")?;
            request = request.bearer_auth(token);
        }
        let response = request.send().await.map_err(|_| TRANSPORT_ERROR)?;
        encode(response, action).await
    }
}

// Match screen-transport.ts. A segment carries the signed time until
// playback instead of the picture metadata. Reject ambiguous replies.
fn segment_start(response: &reqwest::Response) -> CommandResult<i32> {
    let headers = response.headers();
    let mut types = headers.get_all(header::CONTENT_TYPE).iter();
    let mut starts = headers.get_all("x-screen-start").iter();
    let start = starts
        .next()
        .and_then(|v| v.to_str().ok())
        .ok_or(SEGMENT_ERROR)?;
    if response.status() != reqwest::StatusCode::OK
        || types.next().is_none_or(|v| v != "audio/mpeg")
        || types.next().is_some()
        || starts.next().is_some()
        || start.starts_with('+')
        || start.strip_prefix('-').unwrap_or(start).len() > 4
        || headers.contains_key("x-screen-frame")
    {
        return Err(SEGMENT_ERROR.into());
    }
    start
        .parse::<i32>()
        .ok()
        .filter(|offset| (-CLIP_MS..=LEAD_MS).contains(offset))
        .ok_or_else(|| SEGMENT_ERROR.into())
}

// Browser fetch resolves at the headers. Native IPC waits for the body, so
// the midpoint measured by JS is late by half the time spent reading it.
fn write_segment_start(bytes: &mut Vec<u8>, start: i32, elapsed: Duration) {
    let correction = i32::try_from(elapsed.as_millis() / 2).unwrap_or(i32::MAX);
    write_clock(
        bytes,
        start.saturating_sub(correction).max(-CLIP_MS).to_string(),
    );
}

fn write_clock(bytes: &mut Vec<u8>, offset: String) {
    bytes[3..7].copy_from_slice(&(offset.len() as u32).to_be_bytes());
    bytes.splice(7..7, offset.bytes());
}

fn media_clock(response: &reqwest::Response) -> CommandResult<u64> {
    let headers = response.headers();
    let mut types = headers.get_all(header::CONTENT_TYPE).iter();
    let mut times = headers.get_all("x-screen-time").iter();
    let clock = times
        .next()
        .and_then(|v| v.to_str().ok())
        .ok_or(MEDIA_ERROR)?;
    if response.status() != reqwest::StatusCode::OK
        || types.next().is_none_or(|v| v != "application/octet-stream")
        || types.next().is_some()
        || times.next().is_some()
        || !clock.bytes().all(|b| b.is_ascii_digit())
        || headers.contains_key("x-screen-frame")
    {
        return Err(MEDIA_ERROR.into());
    }
    clock
        .parse::<u64>()
        .ok()
        .filter(|time| *time < 1 << 53)
        .ok_or_else(|| MEDIA_ERROR.into())
}

/// Prefix the raw body with status u16 BE, kind u8, metadata length
/// u32 BE, then the corresponding frame or clock header bytes.
/// Keep status even for errors and cap every segment reply, including
/// errors with an unexpected MIME type or no Content-Length.
async fn encode(mut response: reqwest::Response, action: Action) -> CommandResult<Vec<u8>> {
    const JSON: u8 = 0;
    const PNG: u8 = 1;
    const MPEG: u8 = 2;
    const MEDIA: u8 = 3;
    let mut start = None;
    let mut clock = None;
    let (kind, meta, limit) = match action {
        Action::Segment if response.status().is_success() => {
            start = Some((Instant::now(), segment_start(&response)?));
            (MPEG, &[][..], MAX_SEGMENT)
        }
        Action::Segment => (JSON, &[][..], MAX_SEGMENT),
        Action::Media if response.status().is_success() => {
            clock = Some((Instant::now(), media_clock(&response)?));
            (MEDIA, &[][..], MAX_MEDIA)
        }
        Action::Media => (JSON, &[][..], MAX_SEGMENT),
        _ => {
            let headers = response.headers();
            let meta = headers
                .get("x-screen-frame")
                .map(|v| v.as_bytes())
                .unwrap_or_default();
            if headers
                .get(header::CONTENT_TYPE)
                .is_some_and(|v| v == "image/png")
            {
                (PNG, meta, MAX_PNG)
            } else {
                let limit = if matches!(action, Action::Poll)
                    && response.status().is_success()
                    && headers
                        .get(header::CONTENT_TYPE)
                        .is_some_and(|v| v == "application/json")
                {
                    MAX_MANIFEST
                } else {
                    MAX_JSON
                };
                (JSON, meta, limit)
            }
        }
    };
    let length = response.content_length().unwrap_or_default();
    if meta.len() > 1024 || length > limit as u64 {
        return Err(SIZE_ERROR.into());
    }
    let metadata_capacity = if start.is_some() || clock.is_some() {
        16
    } else {
        meta.len()
    };
    let mut bytes = Vec::with_capacity(7 + metadata_capacity + length as usize);
    bytes.extend_from_slice(&response.status().as_u16().to_be_bytes());
    bytes.push(kind);
    bytes.extend_from_slice(&(meta.len() as u32).to_be_bytes());
    bytes.extend_from_slice(meta);
    let offset = bytes.len();
    let max = offset + limit;
    while let Some(chunk) = response.chunk().await.map_err(|_| TRANSPORT_ERROR)? {
        if chunk.len() > max - bytes.len() {
            return Err(SIZE_ERROR.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if let Some((headers_at, start)) = start {
        if bytes.len() == offset {
            return Err(SEGMENT_ERROR.into());
        }
        write_segment_start(&mut bytes, start, headers_at.elapsed());
    }
    if let Some((headers_at, clock)) = clock {
        if bytes.len() == offset {
            return Err(MEDIA_ERROR.into());
        }
        // The host supplied an absolute monotonic timestamp. Advance it to
        // the midpoint of the body transfer for the installed client.
        let now = clock.saturating_add((headers_at.elapsed().as_millis() / 2) as u64);
        write_clock(&mut bytes, now.to_string());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Json, Router,
        body::Body,
        http::{Request, Response, StatusCode},
        response::Redirect,
        routing::post,
    };
    use serde_json::json;

    #[test]
    fn addresses_can_only_select_a_table_origin() {
        assert_eq!(
            table_url("forge.local:47530/screen/", &[])
                .unwrap()
                .as_str(),
            "http://forge.local:47530/"
        );
        let endpoints = ["192.168.1.20:443".parse().unwrap()];
        assert_eq!(
            table_url("https://tv.example/screen", &endpoints)
                .unwrap()
                .as_str(),
            "https://tv.example/"
        );
        assert!(table_url("https://192.168.1.21", &endpoints).is_err());
        assert!(table_url("https://tv.example:8080", &endpoints).is_err());
        for invalid in [
            "",
            "/screen",
            "file:///screen",
            "https://user:secret@host",
            "host?redirect",
            "host/#secret",
            "host/gm",
            "host/api/../screen",
            "host//screen",
        ] {
            assert!(table_url(invalid, &[]).is_err(), "{invalid}");
        }
        assert!(serde_json::from_str::<Action>(r#""../join""#).is_err());
    }

    async fn serve(router: Router) -> (SocketAddr, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        (endpoint, server)
    }

    #[tokio::test]
    async fn pinned_host_cannot_redirect_or_stream_an_unbounded_response() {
        let router = Router::new()
            .route(
                "/api/screen/v3/pair",
                post(|| async { Redirect::temporary("/other") }),
            )
            .route(
                "/api/screen/v3/poll",
                post(|| async {
                    Body::from_stream(futures_util::stream::iter([
                        Ok::<_, std::io::Error>(vec![0; MAX_JSON]),
                        Ok(vec![0]),
                    ]))
                }),
            );
        let (endpoint, server) = serve(router).await;
        let address = format!("http://table.invalid:{}", endpoint.port());
        let tv = Receiver::default();
        let bytes = tv
            .request(
                &address,
                &[endpoint],
                Action::Pair,
                json!({"code":"123456"}),
                None,
            )
            .await
            .unwrap();
        assert_eq!(u16::from_be_bytes([bytes[0], bytes[1]]), 307);
        let error = tv
            .request(
                &address,
                &[endpoint],
                Action::Poll,
                json!({"pages":1}),
                Some("tv"),
            )
            .await
            .unwrap_err();
        assert_eq!(error, SIZE_ERROR);
        server.abort();
    }

    #[test]
    fn installed_timing_removes_half_the_body_delay_from_the_midpoint() {
        for (start, delay, expected) in [
            (1500, Duration::from_millis(600), "1200"),
            (50, Duration::from_millis(600), "-250"),
            (-32, Duration::ZERO, "-32"),
            (-7600, Duration::MAX, "-7680"),
        ] {
            let mut bytes = vec![0, 200, 2, 0, 0, 0, 0, 255, 0, 129];
            write_segment_start(&mut bytes, start, delay);
            assert_eq!(&bytes[..7], &[0, 200, 2, 0, 0, 0, expected.len() as u8]);
            assert_eq!(&bytes[7..7 + expected.len()], expected.as_bytes());
            assert_eq!(&bytes[7 + expected.len()..], &[255, 0, 129]);
        }
    }

    #[tokio::test]
    async fn sound_segments_are_authenticated_and_never_block_control_polls() {
        let router = Router::new()
            .route(
                "/api/screen/v3/poll",
                post(|| async { Json(json!({"state":"blank"})) }),
            )
            .route(
                "/api/screen/v3/segment",
                post(|req: Request<Body>| async move {
                    assert_eq!(req.uri(), "/api/screen/v3/segment");
                    assert_eq!(req.headers()[header::AUTHORIZATION], "Bearer display");
                    assert_eq!(
                        req.headers()[header::ORIGIN],
                        format!("http://{}", req.headers()[header::HOST].to_str().unwrap())
                    );
                    (
                        [("content-type", "audio/mpeg"), ("x-screen-start", "-32")],
                        vec![255u8, 0, 129],
                    )
                }),
            );
        let (endpoint, server) = serve(router).await;
        let address = endpoint.to_string();
        let tv = Receiver::default();
        let segment = |token| {
            tv.request(
                &address,
                &[],
                Action::Segment,
                json!({"revision":7, "index":0}),
                token,
            )
        };
        assert!(segment(None).await.is_err());
        let bytes = segment(Some("display")).await.unwrap();
        assert_eq!(&bytes[..3], &[0, 200, 2]);
        let offset = 7 + u32::from_be_bytes(bytes[3..7].try_into().unwrap()) as usize;
        let start: i32 = std::str::from_utf8(&bytes[7..offset])
            .unwrap()
            .parse()
            .unwrap();
        assert!((-CLIP_MS..=-32).contains(&start));
        assert_eq!(&bytes[offset..], &[255, 0, 129]);

        let _busy = tv.transfers.try_acquire_many(MAX_TRANSFERS as u32).unwrap();
        assert_eq!(segment(Some("display")).await.unwrap_err(), SEGMENT_BUSY);
        let poll = tv
            .request(
                &address,
                &[],
                Action::Poll,
                json!({"pages":1}),
                Some("display"),
            )
            .await
            .unwrap();
        assert_eq!(&poll[..7], &[0, 200, 0, 0, 0, 0, 0]);
        server.abort();
    }

    #[tokio::test]
    async fn pending_visual_images_leave_the_base_frame_blank_and_media_available() {
        use std::sync::Arc;
        let started = Arc::new(Semaphore::new(0));
        let finish = Arc::new(Semaphore::new(0));
        let sending = started.clone();
        let release = finish.clone();
        let router = Router::new()
            .route(
                "/api/screen/v3/poll",
                post(|| async { Json(json!({"state":"blank"})) }),
            )
            .route(
                "/api/screen/v3/media",
                post(|| async {
                    (
                        [
                            ("content-type", "application/octet-stream"),
                            ("x-screen-time", "1"),
                        ],
                        vec![1u8],
                    )
                }),
            )
            .route(
                "/api/screen/v3/frame",
                post(move |Json(req): Json<Value>| {
                    let sending = sending.clone();
                    let release = release.clone();
                    async move {
                        let data = Body::from_stream(futures_util::stream::once(async move {
                            if req.get("visualSeq").is_some() {
                                sending.add_permits(1);
                                release.acquire().await.unwrap().forget();
                            }
                            Ok::<_, std::io::Error>(vec![1u8])
                        }));
                        ([("content-type", "image/png")], data)
                    }
                }),
            );
        let (endpoint, server) = serve(router).await;
        let tv = Receiver::default();
        let address = endpoint.to_string();
        let send = |action, body| tv.request(&address, &[], action, body, Some("display"));
        let images = futures_util::future::join_all(
            (1..=MAX_VISUAL_TRANSFERS)
                .map(|seq| send(Action::Frame, json!({"frame":"picture","visualSeq":seq}))),
        );
        let controls = async {
            tokio::time::timeout(
                Duration::from_secs(5),
                started.acquire_many(MAX_VISUAL_TRANSFERS as u32),
            )
            .await
            .unwrap()
            .unwrap()
            .forget();
            assert_eq!(tv.images.available_permits(), 0);
            assert_eq!(tv.transfers.available_permits(), MAX_TRANSFERS);
            let frame = send(Action::Frame, json!({"frame":"picture"}))
                .await
                .unwrap();
            assert_eq!(&frame[..3], &[0, 200, 1]);
            let segment = send(Action::Media, json!({})).await.unwrap();
            assert_eq!(&segment[..3], &[0, 200, 3]);
            let poll = send(Action::Poll, json!({})).await.unwrap();
            assert_eq!(
                serde_json::from_slice::<Value>(&poll[7..]).unwrap()["state"],
                "blank"
            );
            finish.add_permits(MAX_VISUAL_TRANSFERS);
        };
        let (images, ()) = tokio::join!(images, controls);
        for image in images {
            assert_eq!(&image.unwrap()[..3], &[0, 200, 1]);
        }
        assert_eq!(tv.images.available_permits(), MAX_VISUAL_TRANSFERS);
        server.abort();
    }

    #[tokio::test]
    async fn playback_fragments_keep_their_clock_and_never_block_control() {
        let router = Router::new()
            .route(
                "/api/screen/v3/poll",
                post(|| async { Json(json!({"state":"blank"})) }),
            )
            .route(
                "/api/screen/v3/media",
                post(|req: Request<Body>| async move {
                    assert_eq!(req.headers()[header::AUTHORIZATION], "Bearer display");
                    (
                        [
                            ("content-type", "application/octet-stream"),
                            ("x-screen-time", "2876543210"),
                        ],
                        vec![0u8, 255, 71, 65],
                    )
                }),
            );
        let (endpoint, server) = serve(router).await;
        let address = endpoint.to_string();
        let tv = Receiver::default();
        let media = |token| {
            tv.request(
                &address,
                &[],
                Action::Media,
                json!({"playbackId":"presentation","trackId":"score","index":0}),
                token,
            )
        };
        assert!(media(None).await.is_err());
        let bytes = media(Some("display")).await.unwrap();
        assert_eq!(&bytes[..3], &[0, 200, 3]);
        let offset = 7 + u32::from_be_bytes(bytes[3..7].try_into().unwrap()) as usize;
        let time = std::str::from_utf8(&bytes[7..offset])
            .unwrap()
            .parse::<u64>()
            .unwrap();
        assert!(time >= 2_876_543_210);
        assert_eq!(&bytes[offset..], &[0, 255, 71, 65]);
        let _busy = tv.transfers.try_acquire_many(MAX_TRANSFERS as u32).unwrap();
        let poll = tv
            .request(
                &address,
                &[],
                Action::Poll,
                json!({"pages":1}),
                Some("display"),
            )
            .await
            .unwrap();
        assert_eq!(&poll[..7], &[0, 200, 0, 0, 0, 0, 0]);
        server.abort();
    }

    #[tokio::test]
    async fn playback_rejects_bad_clock_headers_and_oversized_chunks() {
        let response = || Response::builder().header("content-type", "application/octet-stream");
        for time in ["", "-1", "1.5", "+2", "9007199254740992"] {
            let chunk = response()
                .header("x-screen-time", time)
                .body(vec![1u8])
                .unwrap()
                .into();
            assert_eq!(encode(chunk, Action::Media).await.unwrap_err(), MEDIA_ERROR);
        }
        let chunk = response()
            .header("x-screen-time", "1")
            .header("x-screen-time", "2")
            .body(vec![1u8])
            .unwrap()
            .into();
        assert_eq!(encode(chunk, Action::Media).await.unwrap_err(), MEDIA_ERROR);
        let chunk = response()
            .header("x-screen-time", "1")
            .body(vec![0u8; MAX_MEDIA + 1])
            .unwrap()
            .into();
        assert_eq!(encode(chunk, Action::Media).await.unwrap_err(), SIZE_ERROR);
    }

    #[tokio::test]
    async fn segment_size_limit_applies_to_streams_and_failed_requests() {
        let router = Router::new().route(
            "/api/screen/v3/segment",
            post(|Json(req): Json<Value>| async move {
                let mut response = Response::builder()
                    .header("content-type", "audio/mpeg")
                    .header("x-screen-start", "800");
                if req["index"] == 1 {
                    response = response.status(StatusCode::CONFLICT);
                }
                response
                    .body(Body::from_stream(futures_util::stream::iter([
                        Ok::<_, std::io::Error>(vec![0; MAX_SEGMENT]),
                        Ok(vec![0]),
                    ])))
                    .unwrap()
            }),
        );
        let (endpoint, server) = serve(router).await;
        let tv = Receiver::default();
        for index in 0..2 {
            let result = tv
                .request(
                    &endpoint.to_string(),
                    &[],
                    Action::Segment,
                    json!({"revision":7, "index":index}),
                    Some("display"),
                )
                .await;
            assert_eq!(result.unwrap_err(), SIZE_ERROR);
        }
        server.abort();

        let error = |len| {
            Response::builder()
                .status(StatusCode::CONFLICT)
                .header("content-type", "image/png")
                .body(vec![0u8; len])
                .unwrap()
                .into()
        };
        assert_eq!(
            encode(error(MAX_SEGMENT + 1), Action::Segment)
                .await
                .unwrap_err(),
            SIZE_ERROR
        );
        let reply = encode(error(1), Action::Segment).await.unwrap();
        assert_eq!(reply, [1, 153, 0, 0, 0, 0, 0, 0]);
    }

    #[tokio::test]
    async fn segment_success_requires_mpeg_and_a_single_start_time() {
        for (mime, start) in [
            ("application/json", Some("10")),
            ("audio/mpeg", None),
            ("audio/mpeg", Some("nan")),
            ("audio/mpeg", Some("1501")),
            ("audio/mpeg", Some("-7681")),
            ("audio/mpeg", Some("00001")),
            ("audio/mpeg", Some("2147483648")),
            ("audio/mpeg", Some("1.5")),
        ] {
            let mut builder = Response::builder().header("content-type", mime);
            if let Some(value) = start {
                builder = builder.header("x-screen-start", value);
            }
            let response = builder.body(vec![1u8]).unwrap().into();
            assert_eq!(
                encode(response, Action::Segment).await.unwrap_err(),
                SEGMENT_ERROR
            );
        }
        let response = Response::builder()
            .header("content-type", "audio/mpeg")
            .header("x-screen-start", "50")
            .header("x-screen-start", "-50")
            .body(vec![1u8])
            .unwrap()
            .into();
        assert_eq!(
            encode(response, Action::Segment).await.unwrap_err(),
            SEGMENT_ERROR
        );
    }
}
