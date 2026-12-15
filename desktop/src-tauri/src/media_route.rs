//! A capability URL keeps the pinned connection in Rust. mpv receives no resolver credentials.
use crate::models::AppError;
use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::{Certificate, Client, Url};
use serde_json::Value;
use std::{net::Ipv4Addr, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};

fn invalid() -> AppError {
    AppError::network("Cannot verify the private video route.", true)
}

fn private_ip(ip: Ipv4Addr) -> bool {
    ip.is_private() || matches!(ip.octets(), [100, 64..=127, _, _])
}

pub async fn private_stream(source: Url, config: Value) -> Result<String, AppError> {
    let hosts = config["hosts"].as_array().ok_or_else(invalid)?;
    if !(1..=2).contains(&hosts.len()) || config["port"] != 8445 {
        return Err(invalid());
    }
    let der = STANDARD
        .decode(config["certificate"].as_str().ok_or_else(invalid)?)
        .map_err(|_| invalid())?;
    let cert = Certificate::from_der(&der).map_err(|_| invalid())?;
    let client = Client::builder()
        .no_proxy()
        .tls_certs_only([cert])
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .read_timeout(Duration::from_secs(45))
        .build()
        .map_err(|_| invalid())?;
    let mut selected = None;
    for value in hosts {
        let ip = value
            .as_str()
            .ok_or_else(invalid)?
            .parse::<Ipv4Addr>()
            .map_err(|_| invalid())?;
        if !private_ip(ip) {
            return Err(invalid());
        }
        let mut url = Url::parse(&format!("https://{ip}:8445/stream")).map_err(|_| invalid())?;
        // Probe the media-only listener without opening an upstream video.
        if let Ok(Ok(r)) = timeout(Duration::from_secs(4), client.get(url.clone()).send()).await
            && r.status() == 404
        {
            url.set_query(source.query());
            selected = Some(url);
            break;
        }
    }
    let target = selected.ok_or_else(|| {
        AppError::network(
            "Connect to your home network or Tailscale to play this video.",
            true,
        )
    })?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|_| invalid())?;
    let addr = listener.local_addr().map_err(|_| invalid())?;
    let path = format!("/{}", uuid::Uuid::new_v4());
    let local = format!("http://{addr}{path}");
    tokio::spawn(async move {
        let slots = std::sync::Arc::new(tokio::sync::Semaphore::new(8));
        let expiry = tokio::time::Instant::now() + Duration::from_secs(21600);
        loop {
            let deadline = expiry.min(tokio::time::Instant::now() + Duration::from_secs(900));
            let (socket, _) = match tokio::time::timeout_at(deadline, listener.accept()).await {
                Ok(Ok(pair)) => pair,
                Err(_) if deadline < expiry && slots.available_permits() < 8 => continue,
                _ => break,
            };
            let Ok(permit) = slots.clone().try_acquire_owned() else {
                continue;
            };
            let (client, url, path) = (client.clone(), target.clone(), path.clone());
            tokio::spawn(async move {
                let _permit = permit;
                let _ = serve(socket, &client, url, &path).await;
            });
        }
    });
    Ok(local)
}

async fn serve(
    mut socket: TcpStream,
    client: &Client,
    url: Url,
    path: &str,
) -> std::io::Result<()> {
    let mut buf = [0u8; 8192];
    let mut len = 0;
    while len < buf.len() {
        let Ok(Ok(n)) = timeout(Duration::from_secs(5), socket.read(&mut buf[len..])).await else {
            return Ok(());
        };
        if n == 0 {
            return Ok(());
        }
        len += n;
        if buf[..len].windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let Ok(headers) = std::str::from_utf8(&buf[..len]) else {
        return Ok(());
    };
    if !headers.starts_with(&format!("GET {path} HTTP/1.")) || !headers.contains("\r\n\r\n") {
        return Ok(());
    }
    let mut req = client.get(url);
    for line in headers.lines().skip(1).take_while(|l| !l.is_empty()) {
        if let Some((key, val)) = line.split_once(':')
            && key.eq_ignore_ascii_case("range")
        {
            req = req.header("Range", val.trim());
        }
    }
    let Ok(mut res) = req.send().await else {
        return socket
            .write_all(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n")
            .await;
    };
    let mut head = format!("HTTP/1.1 {}\r\nConnection: close\r\n", res.status());
    for key in [
        "content-type",
        "content-length",
        "content-range",
        "accept-ranges",
        "retry-after",
    ] {
        if let Some(value) = res.headers().get(key).and_then(|h| h.to_str().ok()) {
            head.push_str(&format!("{key}: {value}\r\n"));
        }
    }
    socket.write_all(format!("{head}\r\n").as_bytes()).await?;
    while let Ok(Some(chunk)) = res.chunk().await {
        timeout(Duration::from_secs(240), socket.write_all(&chunk)).await??;
    }
    Ok(())
}

#[test]
fn route_is_private_only() {
    for ip in ["10.0.0.1", "192.168.1.1", "100.64.0.1", "100.127.255.254"] {
        assert!(private_ip(ip.parse().unwrap()));
    }
    for ip in ["127.0.0.1", "100.128.0.1", "169.254.169.254", "8.8.8.8"] {
        assert!(!private_ip(ip.parse().unwrap()));
    }
}

#[test]
fn relay_forwards_ranges_without_client_secrets() {
    tauri::async_runtime::block_on(async {
        let origin = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = Url::parse(&format!(
            "http://{}/stream?t=signed",
            origin.local_addr().unwrap()
        ))
        .unwrap();
        let relay = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = relay.local_addr().unwrap();
        let upstream = tokio::spawn(async move {
            let (mut socket, _) = origin.accept().await.unwrap();
            let mut buf = [0; 4096];
            let n = socket.read(&mut buf).await.unwrap();
            let headers = String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase();
            assert!(headers.contains("range: bytes=10-12"));
            assert!(!headers.contains("secret"));
            socket.write_all(b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 10-12/44\r\nContent-Length: 3\r\nConnection: close\r\n\r\nabc").await.unwrap();
        });
        let server = tokio::spawn(async move {
            let (socket, _) = relay.accept().await.unwrap();
            serve(
                socket,
                &Client::builder().no_proxy().build().unwrap(),
                url,
                "/opaque",
            )
            .await
            .unwrap();
        });
        let mut player = TcpStream::connect(addr).await.unwrap();
        player
            .write_all(
                b"GET /opaque HTTP/1.1\r\nRange: bytes=10-12\r\nAuthorization: secret\r\n\r\n",
            )
            .await
            .unwrap();
        let mut text = String::new();
        timeout(Duration::from_secs(5), player.read_to_string(&mut text))
            .await
            .unwrap()
            .unwrap();
        assert!(text.contains("206 Partial Content"));
        assert!(text.contains("content-range: bytes 10-12/44"));
        assert!(text.ends_with("abc"));
        server.await.unwrap();
        upstream.await.unwrap();
    });
}
