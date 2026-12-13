//! Installed screen client. Only fixed screen API requests cross the LAN.
//! The renderer and its short-lived display token stay in the local webview.

use std::{net::SocketAddr, sync::Mutex, time::Duration};

use reqwest::{Client, Url, header};
use serde::Deserialize;
use serde_json::Value;

use super::{CommandResult, lock};

const ADDRESS_ERROR: &str = "Enter the table address or the screen URL shown by the GM.";
const TRANSPORT_ERROR: &str = "Could not reach the table. Check the address and network.";
const SIZE_ERROR: &str = "The screen response was too large.";
const REQUEST_ERROR: &str = "Invalid screen request.";
const MAX_PNG: usize = 10 * 1024 * 1024;
// A 64 KiB handout can expand when escaped as JSON.
const MAX_JSON: usize = 512 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Pair,
    Poll,
    Frame,
}

/// Retain one connection pool, never the code, token or presentation.
#[derive(Default)]
pub(super) struct Receiver(Mutex<Option<Connection>>);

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
        let mut cached = lock(&self.0)?;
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
        let http = self.client(&url, endpoints)?;
        let origin = url.origin().ascii_serialization();
        url.set_path(match action {
            Action::Pair => "/api/screen/pair",
            Action::Poll => "/api/screen/poll",
            Action::Frame => "/api/screen/frame",
        });
        let mut request = http
            .post(url)
            .header(header::ORIGIN, origin)
            .header(header::CONTENT_TYPE, "application/json")
            .body(bytes);
        if !matches!(action, Action::Pair) {
            let token = token
                .filter(|t| !t.is_empty() && t.len() <= 256)
                .ok_or("Missing screen approval.")?;
            request = request.bearer_auth(token);
        }
        let response = request.send().await.map_err(|_| TRANSPORT_ERROR)?;
        encode(response).await
    }
}

/// Binary IPC avoids base64 on every live frame. The receiver needs the
/// HTTP status even for errors (a superseded frame differs from an ended
/// pairing). Prefix the raw body with status u16 BE, PNG flag u8, metadata
/// length u32 BE, then the exact X-Screen-Frame bytes.
async fn encode(mut response: reqwest::Response) -> CommandResult<Vec<u8>> {
    let headers = response.headers();
    let png = headers
        .get(header::CONTENT_TYPE)
        .is_some_and(|v| v == "image/png");
    let meta = headers
        .get("x-screen-frame")
        .map(|v| v.as_bytes())
        .unwrap_or_default();
    let limit = if png { MAX_PNG } else { MAX_JSON };
    let length = response.content_length().unwrap_or_default();
    if meta.len() > 1024 || length > limit as u64 {
        return Err(SIZE_ERROR.into());
    }
    let mut bytes = Vec::with_capacity(7 + meta.len() + length as usize);
    bytes.extend_from_slice(&response.status().as_u16().to_be_bytes());
    bytes.push(u8::from(png));
    bytes.extend_from_slice(&(meta.len() as u32).to_be_bytes());
    bytes.extend_from_slice(meta);
    let max = bytes.len() + limit;
    while let Some(chunk) = response.chunk().await.map_err(|_| TRANSPORT_ERROR)? {
        if chunk.len() > max - bytes.len() {
            return Err(SIZE_ERROR.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Router, body::Body, response::Redirect, routing::post};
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

    #[tokio::test]
    async fn pinned_host_cannot_redirect_or_stream_an_unbounded_response() {
        let router = Router::new()
            .route(
                "/api/screen/pair",
                post(|| async { Redirect::temporary("/other") }),
            )
            .route(
                "/api/screen/poll",
                post(|| async {
                    Body::from_stream(futures_util::stream::iter([
                        Ok::<_, std::io::Error>(vec![0; MAX_JSON]),
                        Ok(vec![0]),
                    ]))
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = listener.local_addr().unwrap();
        let address = format!("http://table.invalid:{}", endpoint.port());
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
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
}
