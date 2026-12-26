//! One temporary host per desktop process. The worker shares no state with the installed app.
use crate::app_error::AppError;
use serde::{Deserialize, Serialize};
#[cfg(windows)]
use std::sync::Mutex;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Action {
    Status,
    Start {
        port: u16,
        password: String,
        web: bool,
    },
    Stop,
    Disconnect,
    Reveal,
    Inspect,
}
#[derive(Default)]
pub struct Manager {
    #[cfg(windows)]
    worker: Mutex<Option<windows_host::Worker>>,
    #[cfg(windows)]
    stopping: std::sync::atomic::AtomicBool,
}
impl Manager {
    pub(crate) fn shutdown(&self) {
        #[cfg(windows)]
        {
            self.stopping
                .store(true, std::sync::atomic::Ordering::Release);
            let worker = self.worker.lock().unwrap_or_else(|e| e.into_inner()).take();
            drop(worker);
        }
    }
}
#[derive(Serialize, Default)]
pub struct Snapshot {
    running: bool,
    port: Option<u16>,
    web_port: Option<u16>,
    peer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    password: Option<String>,
    #[cfg(windows)]
    #[serde(skip_serializing_if = "Option::is_none")]
    system: Option<windows_host::System>,
}

#[cfg(windows)]
mod windows_host {
    use super::*;
    use mxterm_uulan_host::{self as host, Reply, Start};
    use std::{
        io::{BufRead, BufReader, Write},
        net::IpAddr,
        os::windows::{
            io::{AsRawHandle, FromRawHandle, OwnedHandle},
            process::CommandExt,
        },
        path::PathBuf,
        process::{Child, Command, Stdio},
        sync::mpsc::{self, Receiver},
        time::{Duration, Instant},
    };
    use windows::Win32::{Foundation::HANDLE, System::JobObjects::*};

    #[derive(Serialize)]
    pub struct System {
        name: String,
        addresses: Vec<String>,
    }
    fn name() -> String {
        std::env::var("COMPUTERNAME").unwrap_or_else(|_| "Windows".into())
    }
    fn inspect() -> Result<System, String> {
        let mut addresses = if_addrs::get_if_addrs()
            .map_err(|e| format!("无法读取本机地址，{e}"))?
            .into_iter()
            .filter_map(|iface| match iface.ip() {
                IpAddr::V4(ip)
                    if !ip.is_loopback() && !ip.is_unspecified() && !ip.is_link_local() =>
                {
                    Some(ip.to_string())
                }
                _ => None,
            })
            .collect::<Vec<_>>();
        addresses.sort();
        addresses.dedup();
        Ok(System {
            name: name(),
            addresses,
        })
    }
    fn random_password() -> Result<String, String> {
        let mut bytes = [0u8; 16];
        getrandom::fill(&mut bytes).map_err(|_| "无法生成临时密码。")?;
        let alphabet = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        Ok(bytes
            .iter()
            .map(|b| alphabet[(b & 31) as usize] as char)
            .collect())
    }

    // Establish the job before sending any configuration. A crash cannot leave a listener behind.
    fn attach(child: &Child) -> windows::core::Result<OwnedHandle> {
        unsafe {
            let raw = CreateJobObjectW(None, windows_core::PCWSTR::null())?;
            let job = OwnedHandle::from_raw_handle(raw.0);
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                raw,
                JobObjectExtendedLimitInformation,
                &limits as *const _ as *const _,
                std::mem::size_of_val(&limits) as u32,
            )?;
            AssignProcessToJobObject(raw, HANDLE(child.as_raw_handle()))?;
            Ok(job)
        }
    }

    pub(super) struct Worker {
        child: Child,
        _job: OwnedHandle,
        replies: Receiver<Reply>,
        port: u16,
        password: String,
    }

    impl Worker {
        fn spawn(
            exe: PathBuf,
            dir: PathBuf,
            port: u16,
            password: String,
            web: bool,
            stopping: &std::sync::atomic::AtomicBool,
        ) -> Result<(Self, Snapshot), String> {
            let password = if password.is_empty() {
                random_password()?
            } else {
                password
            };
            host::validate(port, &password, web)?;
            let config = Start {
                port,
                password,
                web,
                dir,
                name: name(),
            };
            let mut line = serde_json::to_vec(&config).map_err(|_| "无法准备被控参数。")?;
            line.push(b'\n');
            let mut child = Command::new(exe)
                .arg(host::WORKER)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .creation_flags(0x08000000)
                .spawn()
                .map_err(|e| format!("无法创建被控进程，{e}"))?;
            let job = attach(&child).map_err(|e| {
                let _ = child.kill();
                let _ = child.wait();
                format!("无法绑定被控进程生命周期，{e}")
            })?;
            let out = child.stdout.take().expect("piped output");
            let (tx, replies) = mpsc::sync_channel(1);
            let mut worker = Self {
                child,
                _job: job,
                replies,
                port,
                password: config.password,
            };
            std::thread::Builder::new()
                .name("uulan-host-status".into())
                .spawn(move || {
                    for line in BufReader::new(out).lines() {
                        let Ok(line) = line else { break };
                        let Some(json) = line.strip_prefix(host::REPLY_PREFIX) else {
                            continue;
                        };
                        let Ok(reply) = serde_json::from_str::<Reply>(json) else {
                            break;
                        };
                        if tx.send(reply).is_err() {
                            break;
                        }
                    }
                })
                .map_err(|e| format!("无法读取被控状态，{e}"))?;
            let state = worker.request(&line, Duration::from_secs(12), stopping)?;
            Ok((worker, state))
        }
        fn request(
            &mut self,
            bytes: &[u8],
            timeout: Duration,
            stopping: &std::sync::atomic::AtomicBool,
        ) -> Result<Snapshot, String> {
            self.child
                .stdin
                .as_mut()
                .ok_or("被控管道已关闭。")?
                .write_all(bytes)
                .map_err(|e| format!("无法联系被控进程，{e}"))?;
            // Allow exit to cancel an in-flight startup or status request.
            let deadline = Instant::now() + timeout;
            let reply = loop {
                if stopping.load(std::sync::atomic::Ordering::Acquire) {
                    return Err("应用正在退出，已停止本次共享。".into());
                }
                let wait = deadline.saturating_duration_since(Instant::now());
                match self
                    .replies
                    .recv_timeout(wait.min(Duration::from_millis(50)))
                {
                    Err(mpsc::RecvTimeoutError::Timeout) if Instant::now() < deadline => continue,
                    result => break result,
                }
            };
            match reply {
                Ok(Reply::Ready(s)) => Ok(Snapshot {
                    running: true,
                    port: Some(self.port),
                    web_port: s.web_port,
                    peer: s.peer,
                    ..Default::default()
                }),
                Ok(Reply::Failed(e)) => Err(e),
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    Err("被控进程未及时响应，已停止本次共享。".into())
                }
                Err(_) => Err("被控进程意外退出，请重新开启。".into()),
            }
        }
    }
    impl Drop for Worker {
        fn drop(&mut self) {
            // EOF makes the worker disconnect and restore the desktop first.
            drop(self.child.stdin.take());
            let deadline = Instant::now() + Duration::from_secs(2);
            while Instant::now() < deadline {
                if let Ok(Some(_)) = self.child.try_wait() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
    impl Manager {
        pub(super) fn apply(&self, action: Action, dir: PathBuf) -> Result<Snapshot, String> {
            if matches!(action, Action::Inspect) {
                return Ok(Snapshot {
                    system: Some(inspect()?),
                    ..Default::default()
                });
            }
            let mut slot = self.worker.lock().map_err(|_| "被控状态不可用。")?;
            if self.stopping.load(std::sync::atomic::Ordering::Acquire) {
                return Err("应用正在退出。".into());
            }
            if let Action::Stop = action {
                drop(slot.take());
                return Ok(Snapshot::default());
            }
            if let Action::Start {
                port,
                password,
                web,
            } = action
            {
                if slot.is_some() {
                    return Err("本机被控已开启，请先关闭再修改。".into());
                }
                let exe = std::env::current_exe().map_err(|e| e.to_string())?;
                let (worker, state) = Worker::spawn(exe, dir, port, password, web, &self.stopping)?;
                *slot = Some(worker);
                return Ok(state);
            }
            let Some(worker) = slot.as_mut() else {
                return Ok(Snapshot::default());
            };
            let command: &[u8] = if matches!(action, Action::Disconnect) {
                b"disconnect\n"
            } else {
                b"status\n"
            };
            match worker.request(command, Duration::from_secs(4), &self.stopping) {
                Ok(mut s) => {
                    if matches!(action, Action::Reveal) {
                        s.password = Some(worker.password.clone());
                    }
                    Ok(s)
                }
                Err(message) => {
                    drop(slot.take());
                    Err(message)
                }
            }
        }
    }

    #[test]
    fn inspect_returns_only_host_name_and_addresses() {
        let result = Manager::default()
            .apply(Action::Inspect, PathBuf::new())
            .unwrap();
        let system = serde_json::to_value(result.system.unwrap()).unwrap();
        assert_eq!(system.as_object().unwrap().len(), 2);
        assert!(system["name"].is_string());
        assert!(system["addresses"].is_array());
    }

    #[test]
    fn shutdown_prevents_queued_commands_from_restarting_host() {
        let manager = Manager::default();
        manager.shutdown();
        assert!(manager.apply(Action::Status, PathBuf::new()).is_err());
        manager.shutdown();
    }

    #[test]
    fn temporary_code_uses_fresh_entropy() {
        let a = random_password().unwrap();
        assert_eq!(a.len(), 16);
        assert_ne!(a, random_password().unwrap());
        assert!(host::validate(47800, &a, false).is_ok());
        assert!(!serde_json::to_string(&Snapshot::default())
            .unwrap()
            .contains("password"));
    }
}

#[tauri::command]
pub async fn uulan_host(
    app: tauri::AppHandle,
    window: tauri::Window,
    action: Action,
) -> Result<Snapshot, AppError> {
    #[cfg(not(windows))]
    {
        let _ = (app, window, action);
        Err(super::unsupported())
    }
    #[cfg(windows)]
    {
        use tauri::Manager as _;
        if window.label() != "main" {
            return Err(AppError::new(
                "uulan_window",
                "请在主窗口管理被控。",
                "main window required",
                false,
            ));
        }
        let dir = app
            .path()
            .app_data_dir()
            .map_err(|e| AppError::new("uulan_data_dir", "无法定位 UULAN 设置目录。", e, true))?
            .join("uulan-viewer");
        tauri::async_runtime::spawn_blocking(move || app.state::<Manager>().apply(action, dir))
            .await
            .map_err(|e| AppError::new("uulan_worker", "被控任务未能完成。", e, true))?
            .map_err(|message| AppError::new("uulan_host", &message, &message, true))
    }
}
