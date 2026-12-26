#![cfg(windows)]
//! Interactive Windows host. Run in a dedicated child of the desktop application.
use serde::{Deserialize, Serialize};
use std::{
    io::{self, BufRead, Write},
    net::{Ipv4Addr, TcpListener, UdpSocket},
    path::PathBuf,
    sync::{Arc, Mutex},
};
use uulan_core::{clip_watch, files, net, proto, session};
use uulan_host_core::{Options, Server};
mod host;
mod pixels;
mod win;

pub const REPLY_PREFIX: &str = "mxterm-host-v1 ";
pub const WORKER: &str = "--mxterm-uulan-host";

#[derive(Deserialize, Serialize)]
pub struct Start {
    pub port: u16,
    pub password: String,
    pub web: bool,
    pub dir: PathBuf,
    pub name: String,
}

#[derive(Deserialize, Serialize)]
pub struct State {
    pub peer: Option<String>,
    pub web_port: Option<u16>,
}

#[derive(Serialize, Deserialize)]
pub enum Reply {
    Ready(State),
    Failed(String),
}

pub fn validate(port: u16, password: &str, web: bool) -> Result<(), String> {
    let max = if web { 65532 } else { 65533 };
    if !(1..=max).contains(&port) {
        return Err(format!("请输入 1 到 {max} 之间的控制端口。"));
    }
    if password.trim().chars().count() < 8
        || password.len() > 256
        || password.chars().any(char::is_control)
    {
        return Err("请使用至少 8 个字符、最多 256 字节的临时密码，不能含控制字符。".into());
    }
    Ok(())
}

fn port_error(protocol: &str, port: u16, e: io::Error) -> String {
    if e.kind() == io::ErrorKind::AddrInUse {
        format!("{protocol} 端口 {port} 已被占用，请更改控制端口后重试。")
    } else if e.kind() == io::ErrorKind::PermissionDenied {
        format!("{protocol} 端口 {port} 被独占或受系统限制，请更改控制端口后重试。{e}")
    } else {
        format!("无法使用 {protocol} 端口 {port}，{e}")
    }
}

fn check_ports(port: u16, web: bool) -> Result<(), String> {
    // Windows can allow a wildcard bind alongside a loopback-only listener.
    // The HTTPS gateway must reach our own native listener on loopback.
    // Check both bindings for the control port before probing the media ports.
    for n in 0..=if web { 3 } else { 2 } {
        let p = port + n;
        for ip in [Ipv4Addr::UNSPECIFIED, Ipv4Addr::LOCALHOST] {
            if n == 0 || n == 3 {
                TcpListener::bind((ip, p)).map_err(|e| port_error("TCP", p, e))?;
            }
            if n != 0 {
                UdpSocket::bind((ip, p)).map_err(|e| port_error("UDP", p, e))?;
            }
        }
    }
    Ok(())
}

fn send(reply: Reply) -> io::Result<()> {
    let mut out = io::stdout().lock();
    write!(out, "\n{REPLY_PREFIX}")?;
    serde_json::to_writer(&mut out, &reply)?;
    out.write_all(b"\n")?;
    out.flush()
}

fn serve(opts: Start, commands: impl Iterator<Item = io::Result<String>>) -> Result<(), String> {
    validate(opts.port, &opts.password, opts.web)?;
    check_ports(opts.port, opts.web)?;
    std::fs::create_dir_all(&opts.dir).map_err(|e| format!("无法创建被控目录，{e}"))?;
    uulan_core::config::set_config_dir(opts.dir.clone());
    files::set_stage_dir(host::user_stage());
    // The log callback also receives errors from optional discovery and transport setup.
    let failed = Arc::new(Mutex::new(None));
    let setup = failed.clone();
    uulan_host_core::set_log(move |line| {
        if line.starts_with("discovery responder:") || line.starts_with("web: no WebTransport") {
            *setup.lock().unwrap() = Some(line.to_owned());
        }
    });
    unsafe {
        use windows::Win32::UI::HiDpi::*;
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        windows::Win32::Media::timeBeginPeriod(1);
    }
    let server = Server::start(
        Arc::new(host::platform::WinHost { name: opts.name }),
        Options {
            port: opts.port,
            password: opts.password,
            ..Default::default()
        },
    )
    .map_err(|e| format!("启动被控失败，{e:#}"))?;
    let current = Arc::new(Mutex::new(None));
    let peer = current.clone();
    server.set_on_status(move |state| {
        *peer.lock().unwrap() =
            state.map(|s| format!("{} · {}×{} · {}", s.peer, s.size.0, s.size.1, s.display));
    });
    let gateway = mxterm_uulan_web::Switch::new();
    let web_port = gateway
        .set(&server, opts.web, &opts.dir)
        .map_err(|e| format!("网页端启动失败，{e:#}"))?;
    if let Some(why) = failed.lock().unwrap().take() {
        return Err(format!("无法启动全部监听端口，请检查端口占用。{why}"));
    }
    let report = || {
        send(Reply::Ready(State {
            peer: current.lock().unwrap().clone(),
            web_port,
        }))
    };
    if report().is_ok() {
        for command in commands {
            match command.as_deref() {
                Ok("disconnect") => server.disconnect(),
                Ok("status") => (),
                _ => break,
            }
            if report().is_err() {
                break;
            }
        }
    }
    server.set_enabled(false);
    gateway.off();
    Ok(())
}

pub fn run() {
    let mut commands = io::stdin().lock().lines();
    let Some(Ok(first)) = commands.next() else {
        return;
    };
    let Ok(opts) = serde_json::from_str::<Start>(&first) else {
        return;
    };
    if let Err(message) = serve(opts, commands) {
        let _ = send(Reply::Failed(message));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn limits_and_conflicts() {
        let sample = "temporary-test-value";
        assert!(validate(47800, "", false).is_err());
        assert!(validate(65533, sample, false).is_ok());
        assert!(validate(65533, sample, true).is_err());
        assert!(validate(0, sample, true).is_err());
        assert!(validate(65532, sample, true).is_ok());
        let denied = port_error("TCP", 47800, io::Error::from_raw_os_error(10013));
        assert!(denied.contains("47800") && denied.contains("更改控制端口"));
        // Three distinct dynamic ports guarantee one leaves room for both UDP ports.
        let sockets = (0..3)
            .map(|_| TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap())
            .collect::<Vec<_>>();
        let socket = sockets
            .iter()
            .find(|s| s.local_addr().unwrap().port() <= 65533)
            .unwrap();
        let port = socket.local_addr().unwrap().port();
        // Occupy a media port as well. It may already be in use on a busy machine.
        let _media = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, port + 1));
        let error = check_ports(port, false).unwrap_err();
        assert!(
            error.contains("TCP") && error.contains(&port.to_string()),
            "{error}"
        );
    }
}
