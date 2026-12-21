use std::future::Future;
use std::io;
use std::path::PathBuf;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;

use http_body_util::Full;
use hyper::body::{Bytes, Incoming};
use hyper::Uri;
use hyper_util::client::legacy::Client;
use hyper_util::rt::{TokioExecutor, TokioIo};

#[allow(dead_code)]
#[derive(Clone, Debug)]
pub enum AgentTransport {
    Unix(PathBuf),

    NamedPipe(String),
}

impl AgentTransport {
    pub fn default_host() -> Self {
        #[cfg(target_os = "windows")]
        {
            let sid = current_user_sid().unwrap_or_default();
            AgentTransport::NamedPipe(format!(r"\\.\pipe\admAgent-{}.sock", sid))
        }
        #[cfg(not(target_os = "windows"))]
        {
            let uid = unsafe { libc::getuid() };
            let dir = std::env::var("XDG_RUNTIME_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|_| std::env::temp_dir());
            let mut path = dir.join(format!("admAgent-{}.sock", uid));

            if path.as_os_str().len() > 104 {
                path = PathBuf::from("/tmp").join(format!("admAgent-{}.sock", uid));
            }
            AgentTransport::Unix(path)
        }
    }

    pub fn display(&self) -> String {
        match self {
            AgentTransport::Unix(p) => format!("unix://{}", p.display()),
            AgentTransport::NamedPipe(n) => format!("npipe://{}", n),
        }
    }
}

pub enum AgentStream {
    #[cfg(unix)]
    Unix(tokio::net::UnixStream),
    #[cfg(windows)]
    Pipe(tokio::net::windows::named_pipe::NamedPipeClient),
}

#[cfg(unix)]
impl tokio::io::AsyncRead for AgentStream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        match self.get_mut() {
            AgentStream::Unix(s) => Pin::new(s).poll_read(cx, buf),
            #[cfg(windows)]
            AgentStream::Pipe(p) => Pin::new(p).poll_read(cx, buf),
        }
    }
}

#[cfg(unix)]
impl tokio::io::AsyncWrite for AgentStream {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        match self.get_mut() {
            AgentStream::Unix(s) => Pin::new(s).poll_write(cx, buf),
            #[cfg(windows)]
            AgentStream::Pipe(p) => Pin::new(p).poll_write(cx, buf),
        }
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            AgentStream::Unix(s) => Pin::new(s).poll_flush(cx),
            #[cfg(windows)]
            AgentStream::Pipe(p) => Pin::new(p).poll_flush(cx),
        }
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            AgentStream::Unix(s) => Pin::new(s).poll_shutdown(cx),
            #[cfg(windows)]
            AgentStream::Pipe(p) => Pin::new(p).poll_shutdown(cx),
        }
    }
}

#[cfg(windows)]
impl tokio::io::AsyncRead for AgentStream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        match self.get_mut() {
            AgentStream::Pipe(p) => Pin::new(p).poll_read(cx, buf),
            #[cfg(unix)]
            AgentStream::Unix(s) => Pin::new(s).poll_read(cx, buf),
        }
    }
}

#[cfg(windows)]
impl tokio::io::AsyncWrite for AgentStream {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        match self.get_mut() {
            AgentStream::Pipe(p) => Pin::new(p).poll_write(cx, buf),
            #[cfg(unix)]
            AgentStream::Unix(s) => Pin::new(s).poll_write(cx, buf),
        }
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            AgentStream::Pipe(p) => Pin::new(p).poll_flush(cx),
            #[cfg(unix)]
            AgentStream::Unix(s) => Pin::new(s).poll_flush(cx),
        }
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            AgentStream::Pipe(p) => Pin::new(p).poll_shutdown(cx),
            #[cfg(unix)]
            AgentStream::Unix(s) => Pin::new(s).poll_shutdown(cx),
        }
    }
}

#[cfg(target_os = "windows")]
fn current_user_sid() -> io::Result<String> {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
    use windows::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    unsafe {
        let mut token = Default::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
            return Err(io::Error::last_os_error());
        }

        let mut size: u32 = 0;
        let _ = GetTokenInformation(token, TokenUser, None, 0, &mut size);
        let mut buf = vec![0u8; size.max(1) as usize];
        if GetTokenInformation(
            token,
            TokenUser,
            Some(buf.as_mut_ptr() as *mut _),
            size,
            &mut size,
        )
        .is_err()
        {
            return Err(io::Error::last_os_error());
        }
        let tu = &*(buf.as_ptr() as *const TOKEN_USER);
        let mut sid_str: PWSTR = PWSTR::null();
        if ConvertSidToStringSidW(tu.User.Sid, &mut sid_str).is_err() {
            return Err(io::Error::last_os_error());
        }
        let s = sid_str.to_string().unwrap_or_default();
        let _ = LocalFree(HLOCAL(sid_str.0 as *mut _));
        if s.is_empty() {
            return Err(io::Error::new(io::ErrorKind::Other, "无法获取当前用户 SID"));
        }
        Ok(s)
    }
}

impl hyper_util::client::legacy::connect::Connection for AgentStream {
    fn connected(&self) -> hyper_util::client::legacy::connect::Connected {
        hyper_util::client::legacy::connect::Connected::new()
    }
}

#[derive(Clone)]
pub struct AgentConnector {
    pub transport: AgentTransport,
    pub connect_timeout: Duration,
}

impl AgentConnector {
    async fn connect(self) -> io::Result<AgentStream> {
        match self.transport {
            AgentTransport::Unix(path) => {
                #[cfg(unix)]
                {
                    let s = tokio::net::UnixStream::connect(path).await?;
                    Ok(AgentStream::Unix(s))
                }
                #[cfg(not(unix))]
                {
                    let _ = &path;
                    Err(io::Error::new(
                        io::ErrorKind::Unsupported,
                        "unix socket 不支持当前平台",
                    ))
                }
            }
            AgentTransport::NamedPipe(_name) => {
                #[cfg(windows)]
                {
                    let p = connect_pipe(&_name).await?;
                    Ok(AgentStream::Pipe(p))
                }
                #[cfg(not(windows))]
                {
                    Err(io::Error::new(
                        io::ErrorKind::Unsupported,
                        "named pipe 不支持当前平台",
                    ))
                }
            }
        }
    }
}

impl tower_service::Service<Uri> for AgentConnector {
    type Response = TokioIo<AgentStream>;
    type Error = io::Error;
    type Future = Pin<Box<dyn Future<Output = Result<Self::Response, Self::Error>> + Send>>;

    fn poll_ready(&mut self, _cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        Poll::Ready(Ok(()))
    }

    fn call(&mut self, _req: Uri) -> Self::Future {
        let this = self.clone();
        let timeout = self.connect_timeout;
        Box::pin(async move {
            let fut = this.connect();
            match tokio::time::timeout(timeout, fut).await {
                Ok(r) => r.map(TokioIo::new),
                Err(_) => Err(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "连接 admAgent server 超时",
                )),
            }
        })
    }
}

#[cfg(windows)]
async fn connect_pipe(name: &str) -> io::Result<tokio::net::windows::named_pipe::NamedPipeClient> {
    use tokio::net::windows::named_pipe::ClientOptions;
    const ERROR_PIPE_BUSY: i32 = 231;
    let mut attempt = 0u32;
    loop {
        match ClientOptions::new().open(name) {
            Ok(c) => return Ok(c),
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) && attempt < 10 => {
                attempt += 1;
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            Err(e) => return Err(e),
        }
    }
}

pub type AgentHttpClient = Client<AgentConnector, Full<Bytes>>;

pub fn build_client(
    transport: &AgentTransport,
    connect_timeout: Duration,
) -> Result<AgentHttpClient, String> {
    let connector = AgentConnector {
        transport: transport.clone(),
        connect_timeout,
    };
    Ok(Client::builder(TokioExecutor::new()).build(connector))
}

pub fn uri_for(path: &str) -> Result<Uri, String> {
    Uri::builder()
        .scheme("http")
        .authority("agent")
        .path_and_query(path)
        .build()
        .map_err(|e| format!("无效的请求路径 {}: {}", path, e))
}

pub async fn send(
    client: &AgentHttpClient,
    method: &str,
    path: &str,
    body: Option<serde_json::Value>,
) -> Result<(u16, Vec<u8>), String> {
    send_with_request_id(client, method, path, body, None).await
}

pub async fn send_with_request_id(
    client: &AgentHttpClient,
    method: &str,
    path: &str,
    body: Option<serde_json::Value>,
    request_id: Option<&str>,
) -> Result<(u16, Vec<u8>), String> {
    use http_body_util::BodyExt;
    use http_body_util::Full;
    use hyper::body::Bytes;

    let uri = uri_for(path)?;
    let mut builder = hyper::Request::builder().method(method).uri(uri).header(
        "x-adm-req-id",
        request_id
            .map(str::to_string)
            .unwrap_or_else(|| crate::common::logging::new_id("r")),
    );
    if body.is_some() {
        builder = builder.header("content-type", "application/json");
    }
    let payload = body.map(|b| b.to_string().into_bytes()).unwrap_or_default();
    let req = builder
        .body(Full::new(Bytes::from(payload)))
        .map_err(|e| format!("构建请求失败: {}", e))?;
    let resp = client
        .request(req)
        .await
        .map_err(|e| format!("HTTP 请求失败: {}", e))?;
    let status = resp.status().as_u16();
    let collected = resp
        .into_body()
        .collect()
        .await
        .map_err(|e| format!("读取响应失败: {}", e))?;
    Ok((status, collected.to_bytes().to_vec()))
}

pub async fn stream_get(client: &AgentHttpClient, path: &str) -> Result<(u16, Incoming), String> {
    use http_body_util::Full;
    use hyper::body::Bytes;

    let uri = uri_for(path)?;
    let req = hyper::Request::builder()
        .method("GET")
        .uri(uri)
        .header("x-adm-req-id", crate::common::logging::new_id("r"))
        .body(Full::new(Bytes::new()))
        .map_err(|e| format!("构建请求失败: {}", e))?;
    let resp = client
        .request(req)
        .await
        .map_err(|e| format!("HTTP 请求失败: {}", e))?;
    Ok((resp.status().as_u16(), resp.into_body()))
}

pub async fn health_check(client: &AgentHttpClient) -> bool {
    match tokio::time::timeout(
        Duration::from_secs(3),
        send(client, "GET", "/v1/health", None),
    )
    .await
    {
        Ok(Ok((status, _))) => (200..300).contains(&status),
        _ => false,
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::process::Stdio;

    #[tokio::test]
    async fn named_pipe_health_check_against_real_server() {
        let exe = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../admAgent/admAgent.exe");
        if !exe.exists() {
            eprintln!("[test] admAgent.exe 不存在，跳过");
            return;
        }
        let transport = AgentTransport::default_host();
        eprintln!("[test] 默认传输地址: {}", transport.display());
        let client = build_client(&transport, Duration::from_secs(2)).expect("build client");

        let mut spawned: Option<tokio::process::Child> = None;
        let mut healthy = health_check(&client).await;
        if !healthy {
            let mut cmd = tokio::process::Command::new(&exe);
            cmd.arg("server")
                .kill_on_drop(true)
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            cmd.creation_flags(0x08000000);
            let child = cmd.spawn().expect("spawn admAgent server");
            spawned = Some(child);
            let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
            while tokio::time::Instant::now() < deadline {
                if health_check(&client).await {
                    healthy = true;
                    break;
                }
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
        }
        assert!(
            healthy,
            "named pipe 健康检查失败，transport={}",
            transport.display()
        );
        if let Some(mut c) = spawned {
            let _ = c.start_kill();
        }
    }
}
