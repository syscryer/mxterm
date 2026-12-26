//! Windows viewer for a child HWND. The host owns all window messages and tab selection.
#![cfg(windows)]
use anyhow::{Context, Result};
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
        mpsc::{self, Receiver, RecvTimeoutError},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
pub use uulan_core::{config, discovery, session_ui};
mod controls;
pub use controls::{cover_preview, store_cover};
mod transfer;
pub use transfer::{
    browser_key, choose, dropped, local_paste, receive_image, set_directory, ClipboardImage,
    Download, LocalPaste,
};
use uulan_core::files;
#[path = "upstream/browse.rs"]
mod browse;
#[path = "upstream/clipboard.rs"]
mod clipboard;
#[path = "upstream/clipfiles.rs"]
mod clipfiles;
#[path = "upstream/shell.rs"]
mod shell;
use windows::Win32::Foundation::{COLORREF, LPARAM, WPARAM};
#[derive(Clone, Copy)]
pub struct BrowserColors {
    pub dark: bool,
    pub bg: COLORREF,
    pub field: COLORREF,
    pub text: COLORREF,
    pub dim: COLORREF,
    pub error: COLORREF,
}
// The native list header sends NM_CUSTOMDRAW to the list itself. On a
// light Windows desktop the dark header otherwise retains black text.
unsafe fn style_header(list: HWND, text: COLORREF) {
    use windows::Win32::Foundation::LRESULT;
    use windows::Win32::UI::{
        Controls::*,
        Shell::{DefSubclassProc, SetWindowSubclass},
        WindowsAndMessaging::WM_NOTIFY,
    };
    unsafe extern "system" fn header(
        hwnd: HWND,
        msg: u32,
        w: WPARAM,
        l: LPARAM,
        _: usize,
        text: usize,
    ) -> LRESULT {
        if msg == WM_NOTIFY && l.0 != 0 && (*(l.0 as *const NMHDR)).code == NM_CUSTOMDRAW {
            let draw = &*(l.0 as *const NMCUSTOMDRAW);
            if draw.dwDrawStage == CDDS_PREPAINT {
                return LRESULT(CDRF_NOTIFYITEMDRAW as isize);
            }
            if draw.dwDrawStage == CDDS_ITEMPREPAINT {
                windows::Win32::Graphics::Gdi::SetTextColor(draw.hdc, COLORREF(text as u32));
                return LRESULT(CDRF_NEWFONT as isize);
            }
        }
        DefSubclassProc(hwnd, msg, w, l)
    }
    if !SetWindowSubclass(list, Some(header), 1, text.0 as usize).as_bool() {
        eprintln!("[uulan] Cannot theme download columns");
    }
}
fn post(hwnd: isize, msg: u32, w: usize) {
    unsafe {
        let _ = windows::Win32::UI::WindowsAndMessaging::PostMessageW(
            HWND(hwnd as *mut _),
            msg,
            WPARAM(w),
            LPARAM(0),
        );
    }
}
use uulan_core::{
    net::{self, now_us, AudioQueue, Client, Event, Frame, InputSender, Stats},
    proto,
};
use windows::Win32::{
    Foundation::HWND,
    Media::MediaFoundation::{MFShutdown, MFStartup, MFSTARTUP_NOSOCKET, MF_VERSION},
    System::{
        Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED},
        Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_HIGHEST},
    },
};
#[path = "upstream/audio.rs"]
mod audio;
#[path = "upstream/cursor.rs"]
mod cursor;
#[path = "upstream/d3d11va.rs"]
mod d3d11va;
#[path = "upstream/decoder.rs"]
mod decoder;
#[path = "upstream/hevc.rs"]
mod hevc;
#[path = "upstream/pixels.rs"]
mod pixels;
#[path = "upstream/regions.rs"]
mod regions;
#[path = "upstream/renderer.rs"]
mod renderer;

static MF_INIT_LOCK: Mutex<()> = Mutex::new(());
fn log_crumb(msg: &str) {
    uulan_core::crumb(msg)
}

#[derive(Default)]
struct Shared {
    client_size: AtomicU64,
    resized: AtomicBool,
    stream_size: AtomicU64,
    quit: AtomicBool,
    vsync: AtomicBool,
    decoder_name: Mutex<String>,
    audio: Mutex<Option<Arc<AudioQueue>>>,
    drawing_since: AtomicU64,
    hb_render: AtomicU64,
}
include!("upstream/pipeline.rs");

#[derive(Clone)]
pub struct Options {
    pub host: String,
    pub port: u16,
    pub password: String,
    pub display_id: u32,
    pub video: config::Settings,
}

pub enum Status {
    Connecting,
    Ready(u32),
    Reconnecting,
    Failed(String),
}

struct Link {
    stream: session_ui::Stream,
    files: transfer::Exchange,
    cursor_in_video: bool,
    clipboard: bool,
    clipboard_focused: bool,
    copied: Option<String>,
    deferred_keys: std::cell::RefCell<Option<Vec<(u16, bool)>>>,
    sample: Instant,
    presented: Arc<AtomicBool>,
    no_444: Arc<AtomicBool>,
    cursors: cursor::Cursors,
    cursor_id: u32,
    input: Arc<InputSender>,
    stats: Arc<Stats>,
    audio: Option<Arc<AudioQueue>>,
    events: Receiver<Event>,
    _closer: net::Closer,
}

pub struct Viewer {
    window: isize,
    game: bool,
    fallback_444: bool,
    privacy: uulan_core::session::Privacy,
    audio_started: bool,
    hevc: Arc<AtomicBool>,
    hevc_444: Arc<AtomicBool>,
    settings: Options,
    shared: Arc<Shared>,
    streams: mpsc::Sender<Stream>,
    pending: Option<Receiver<Result<Client>>>,
    render_error: Receiver<String>,
    renderer: Option<thread::JoinHandle<()>>,
    link: Option<Link>,
    visible: bool,
    retry_at: Option<Instant>,
    retries: u8,
    started: Instant,
    failed: Option<String>,
}

// The pinned core formats TCP connect errors as messages containing a SocketAddr.
// Only retry transport failures, never a rejected handshake or an explicit disconnect.
fn is_network_error(error: &anyhow::Error) -> bool {
    error.downcast_ref::<std::io::Error>().is_some()
        || error
            .to_string()
            .split([' ', '：'])
            .any(|part| part.parse::<std::net::SocketAddrV4>().is_ok())
}

impl Viewer {
    /// # Safety
    /// Keep the dedicated child HWND valid through stop_rendering and until its
    /// returned thread has finished. Destroy the child on its owner thread.
    pub unsafe fn new(hwnd: isize, size: (u32, u32), settings: Options) -> Result<Self> {
        anyhow::ensure!(
            (1..=65533).contains(&settings.port),
            "UULAN 控制端口应在 1–65533 之间"
        );
        let shared = Arc::new(Shared::default());
        shared.set_size(size.0, size.1);
        let renderer = renderer::Renderer::new(HWND(hwnd as *mut _), size, false)?;
        let (streams, rx) = mpsc::channel();
        let (tx, render_error) = mpsc::channel();
        let mut viewer = Self {
            window: hwnd,
            game: false,
            fallback_444: false,
            privacy: Default::default(),
            audio_started: false,
            hevc: Default::default(),
            hevc_444: Default::default(),
            settings,
            shared: shared.clone(),
            streams,
            pending: None,
            render_error,
            renderer: None,
            link: None,
            visible: false,
            retry_at: None,
            retries: 0,
            started: Instant::now(),
            failed: None,
        };
        viewer.connect()?;
        let drawing = shared.clone();
        viewer.renderer = Some(thread::Builder::new().name("uulan-render".into()).spawn(
            move || {
                if let Err(e) = render_thread(renderer, &drawing, rx) {
                    let _ = tx.send(format!("{e:#}"));
                }
            },
        )?);
        Ok(viewer)
    }

    /// Keep the native child alive until the returned renderer has exited.
    pub fn stop_rendering(&mut self) -> Option<thread::JoinHandle<()>> {
        self.shared.quit.store(true, Relaxed);
        self.release();
        self.pending = None;
        self.link = None;
        self.renderer.take()
    }

    pub fn options(&self) -> &Options {
        &self.settings
    }

    fn connect(&mut self) -> Result<()> {
        let screen = unsafe {
            use windows::Win32::Graphics::Gdi::{
                GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
            };
            let hwnd = HWND(self.window as *mut _);
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut info)
                .as_bool()
                .then(|| {
                    let r = info.rcMonitor;
                    let scale = windows::Win32::UI::HiDpi::GetDpiForWindow(hwnd).max(96) * 100 / 96;
                    (
                        (r.right - r.left) as u16,
                        (r.bottom - r.top) as u16,
                        scale as u16,
                    )
                })
        };
        let mut o = self.settings.clone();
        o.video.cursor_in_video |= self.game;
        let resume = self.privacy.reapply().is_some();
        let (tx, rx) = mpsc::channel();
        let (w, h) = self.shared.size();
        let shared = self.shared.clone();
        shared.vsync.store(o.video.vsync, Relaxed);
        let available = self.hevc.clone();
        let full_chroma = self.hevc_444.clone();
        self.started = Instant::now();
        thread::Builder::new()
            .name("uulan-connect".into())
            .spawn(move || {
                if shared.quit.load(Relaxed) {
                    return;
                }
                // Resolve the current monitor on each connection. An offline discovery
                // service must not block a manual connection to the control port.
                let found = discovery::probe(&o.host, o.port, Duration::from_millis(500));
                let display = found.as_ref().and_then(|d| {
                    d.displays.iter().find(|screen| {
                        if o.display_id == 0 {
                            screen.main
                        } else {
                            screen.id == o.display_id
                        }
                    })
                });
                let native = display
                    .filter(|d| d.width > 0 && d.height > 0)
                    .map(|d| (d.width as u32, d.height as u32));
                let mut settings = o.video.for_host(found.as_ref().map(|f| f.os));
                let hevc = decoder::hevc_available();
                available.store(hevc, Relaxed);
                full_chroma.store(hevc && decoder::hevc_444_available(), Relaxed);
                if !hevc && settings.codec == config::CodecPref::Hevc {
                    let _ = tx.send(Err(anyhow::anyhow!(
                        "此设备不支持 HEVC 解码，请改用自动或 H.264。"
                    )));
                    return;
                }
                if settings.chroma_444 && !settings.composes_regions() {
                    settings.chroma_444 = full_chroma.load(Relaxed);
                }
                let mut params = settings.to_params(&o.password, o.display_id, native, hevc);
                params.screen = screen;
                if settings.codec == config::CodecPref::Auto
                    && hevc
                    && screen.is_some_and(|(w, h, _)| w.max(h) as u32 > config::H264_MAX_SIDE)
                {
                    params.hevc = true;
                }
                params.resume_privacy = resume;
                params.viewport = Some((w as u16, h as u16));
                if !shared.quit.load(Relaxed) {
                    let result = net::connect(&o.host, o.port, &params).and_then(|client| {
                        if client.info.chroma_444
                            && !client.info.regions
                            && !full_chroma.load(Relaxed)
                        {
                            client.closer.coming_back();
                            params.chroma_444 = false;
                            return net::connect(&o.host, o.port, &params);
                        }
                        Ok(client)
                    });
                    let _ = tx.send(result);
                }
            })?;
        self.pending = Some(rx);
        Ok(())
    }

    fn install(&mut self, c: Client) -> Result<()> {
        let info = c.info;
        anyhow::ensure!(
            !self.fallback_444 || !info.chroma_444,
            "对端仍在发送无法解码的 4:4:4 画面"
        );
        let audio = info.audio && self.settings.video.audio;
        if audio && !self.audio_started {
            let shared = self.shared.clone();
            thread::Builder::new()
                .name("uulan-audio".into())
                .spawn(move || audio::run(&shared))?;
            self.audio_started = true;
        }
        c.input.swap_ctrl_cmd.store(
            info.host_os == proto::OS_MAC && self.settings.video.swap_ctrl_cmd,
            Relaxed,
        );
        let presented = Arc::new(AtomicBool::new(false));
        let no_444 = Arc::new(AtomicBool::new(false));
        self.streams
            .send(Stream {
                no_444: no_444.clone(),
                presented: presented.clone(),
                frames: c.frames,
                video: (info.width, info.height),
                hevc: info.hevc,
                regions: info.regions,
                chroma_444: info.chroma_444,
                dual_atlas: info.dual_atlas,
                fps: info.fps,
                stats: c.stats.clone(),
                input: c.input.clone(),
            })
            .map_err(|_| anyhow::anyhow!("视频渲染线程已退出"))?;
        if let Some(mode) = self.privacy.reapply() {
            c.input.privacy(mode, self.privacy.screen);
        }
        self.link = Some(Link {
            files: transfer::Exchange::new(&info),
            cursor_in_video: info.cursor_in_video,
            stream: session_ui::Stream::from_info(&info, None),
            clipboard: info.clipboard && self.settings.video.clipboard,
            clipboard_focused: false,
            copied: None,
            deferred_keys: Default::default(),
            sample: Instant::now(),
            presented,
            no_444,
            cursors: Default::default(),
            cursor_id: 0,
            input: c.input,
            stats: c.stats,
            audio: audio.then_some(c.audio),
            events: c.events,
            _closer: c.closer,
        });
        if self.game {
            self.link
                .as_ref()
                .unwrap()
                .files
                .notify("游戏模式已开启，按 Ctrl+Alt+Shift+G 退出");
        }
        if self.fallback_444 || (self.settings.video.chroma_444 && !info.chroma_444) {
            self.fallback_444 = false;
            self.settings.video.chroma_444 = false;
            self.link
                .as_ref()
                .unwrap()
                .files
                .notify("当前设备或编码无法使用 4:4:4，已切换至 4:2:0");
        }
        self.sync_visibility();
        self.started = Instant::now();
        Ok(())
    }
    pub fn visible(&mut self, on: bool) {
        if self.visible != on {
            self.visible = on;
            self.blur_clipboard();
            if !on {
                if let Some(l) = self.link.as_mut() {
                    l.files.hidden();
                }
            }
            if on {
                self.reset_stats();
            }
            self.sync_visibility();
        }
    }
    pub fn blur_clipboard(&mut self) {
        if let Some(link) = &mut self.link {
            link.files.blur();
            if link.deferred_keys.take().is_some() {
                link.input.release_all();
            }
            link.clipboard_focused = false;
            link.copied = None;
        }
    }
    fn sync_visibility(&self) {
        if let Some(link) = &self.link {
            if !self.visible {
                self.release();
            }
            link.input.set_visible(self.visible);
            *self.shared.audio.lock().unwrap() = if self.visible {
                link.audio.clone()
            } else {
                None
            };
            if self.visible {
                let (w, h) = self.shared.size();
                link.input.viewport(w, h);
                link.input.request_keyframe_throttled();
            }
        }
    }
    pub fn resize(&self, w: u32, h: u32) {
        if w < 1 || h < 1 || self.shared.size() == (w, h) {
            return;
        }
        self.shared.set_size(w, h);
        if let Some(link) = &self.link {
            if self.visible && w >= 64 && h >= 64 {
                link.input.viewport(w, h);
            }
        }
    }
    fn lost(&mut self, msg: String) -> Result<Status> {
        self.link = None;
        *self.shared.audio.lock().unwrap() = None;
        if self.retries >= 3 {
            anyhow::bail!(msg)
        }
        self.retry_at = Some(Instant::now() + Duration::from_secs(1 << self.retries));
        self.retries += 1;
        Ok(Status::Reconnecting)
    }
    pub fn poll(&mut self, focused: bool) -> Status {
        if let Some(e) = &self.failed {
            return Status::Failed(e.clone());
        }
        match self.tick(focused) {
            Ok(s) => s,
            Err(e) => {
                self.shared.quit.store(true, Relaxed);
                self.link = None;
                self.pending = None;
                self.failed = Some(format!("{e:#}"));
                Status::Failed(format!("{e:#}"))
            }
        }
    }
    fn tick(&mut self, focused: bool) -> Result<Status> {
        use mpsc::TryRecvError::*;
        match self.render_error.try_recv() {
            Ok(msg) => anyhow::bail!(msg),
            Err(Disconnected) => anyhow::bail!("视频渲染线程已退出"),
            Err(Empty) => {}
        }
        if let Some(at) = self.retry_at {
            if Instant::now() >= at {
                self.retry_at = None;
                self.connect()?;
            }
            return Ok(Status::Reconnecting);
        }
        if let Some(rx) = &self.pending {
            match rx.try_recv() {
                Ok(result) => {
                    self.pending = None;
                    match result {
                        Ok(c) => self.install(c)?,
                        Err(e) if self.retries > 0 && is_network_error(&e) => {
                            return self.lost(e.to_string())
                        }
                        Err(e) => return Err(e),
                    }
                }
                Err(Disconnected) => anyhow::bail!("连接线程已退出"),
                Err(Empty) if self.started.elapsed().as_secs() > 15 => {
                    anyhow::bail!("UULAN 握手超时")
                }
                Err(Empty) => {
                    return Ok(if self.retries == 0 {
                        Status::Connecting
                    } else {
                        Status::Reconnecting
                    })
                }
            }
        }
        // A decoder failure can discard the stream even if the peer has just
        // announced 4:2:0. Recreate that decoder once for the negotiated fallback.
        if self
            .link
            .as_ref()
            .is_some_and(|l| l.no_444.swap(false, Relaxed))
        {
            self.settings.video.chroma_444 = false;
            self.fallback_444 = true;
            self.renegotiate();
            return Ok(Status::Reconnecting);
        }
        let link = self.link.as_mut().context("没有活动的远程会话")?;
        link.copied = None;
        if !focused && link.clipboard_focused {
            link.files.blur();
            link.deferred_keys.take();
            link.input.release_all();
            link.clipboard_focused = false;
        }
        for _ in 0..256 {
            match link.events.try_recv() {
                Ok(Event::Clipboard(text))
                    if focused
                        && self.visible
                        && link.clipboard
                        && link.clipboard_focused
                        && link.presented.load(Relaxed)
                        && !text.is_empty()
                        && !text.contains('\0') =>
                {
                    link.files.remote_text();
                    link.copied = Some(text);
                }
                Ok(Event::ClipboardFiles(clip))
                    if focused
                        && self.visible
                        && link.clipboard
                        && link.clipboard_focused
                        && link.presented.load(Relaxed) =>
                {
                    if !clip.tops.is_empty() {
                        link.copied = None;
                    }
                    link.files.remote(clip);
                }
                Ok(Event::Notice(text)) => link.files.notify(text),
                Ok(Event::Privacy(state, why)) => {
                    let (msg, send) = self.privacy.on_state(state, &why);
                    if let Some(mode) = send {
                        link.input.privacy(mode, self.privacy.screen)
                    }
                    if let Some(text) = msg {
                        link.files.notify(text)
                    }
                }
                Ok(Event::InputBlocked(name)) => link.files.notify(match name {
                    Some(app) => format!("对端权限不足，无法操作 {app}"),
                    None => "已恢复远程输入".to_owned(),
                }),
                Ok(Event::Chroma(chroma)) => {
                    link.stream.chroma_444 = chroma;
                    self.settings.video.chroma_444 = chroma;
                    if !chroma {
                        link.files.notify("对端已回退到 4:2:0")
                    }
                }
                Ok(Event::StreamTargets { fps, kbps, .. }) => {
                    link.stream.fps = fps.into();
                    link.stream.kbps = kbps;
                }
                Ok(Event::CursorShape {
                    id,
                    w,
                    h,
                    hot_x,
                    hot_y,
                    bgra,
                    ..
                }) if (1..=512).contains(&w)
                    && (1..=512).contains(&h)
                    && bgra.len() == w as usize * h as usize * 4 =>
                {
                    link.cursors.add(
                        id,
                        cursor::Shape {
                            w: w.into(),
                            h: h.into(),
                            hot_x: hot_x.into(),
                            hot_y: hot_y.into(),
                            bgra,
                        },
                    );
                    link.cursor_id = id;
                }
                Ok(Event::CursorSet(id)) if link.cursors.has(id) => link.cursor_id = id,
                Ok(Event::Bye(proto::BYE_REPLACED)) => anyhow::bail!("另一台设备接管了连接"),
                Ok(Event::Bye(_)) => anyhow::bail!("被控端结束了连接"),
                Ok(Event::HostError { text, retry: false }) => anyhow::bail!(text),
                Ok(Event::SecureDesktop(true)) => {
                    anyhow::bail!("无法访问安全桌面，请解锁被控端后重试")
                }
                Ok(
                    Event::Disconnected(msg)
                    | Event::HostError {
                        text: msg,
                        retry: true,
                    },
                ) => return self.lost(msg),
                Err(Disconnected) => return self.lost("远程连接已断开".into()),
                Err(Empty) => {
                    // Drain any updates queued while hidden before accepting new copies.
                    link.clipboard_focused =
                        focused && self.visible && link.presented.load(Relaxed);
                    break;
                }
                _ => {}
            }
        }
        if link.poll_files(focused && self.visible) {
            if let Some(keys) = link.deferred_keys.take() {
                for (code, down) in keys {
                    link.input.key(code, down);
                }
            }
        }
        if link.presented.load(Relaxed) {
            let dimensions = self.shared.stream_size.load(Relaxed);
            if dimensions > 0 {
                link.stream.width = (dimensions >> 32) as u32;
                link.stream.height = dimensions as u32;
            }
            if link.stream.decoder.is_none() {
                let name = self.shared.decoder_name.lock().unwrap();
                if !name.is_empty() {
                    link.stream.decoder = Some(name.clone());
                }
            }
            self.retries = 0;
            return Ok(Status::Ready(
                (link.stats.rtt_us.load(Relaxed) / 1000) as u32,
            ));
        }
        if !self.visible {
            self.started = Instant::now();
        }
        if self.started.elapsed().as_secs() > 15 {
            anyhow::bail!("未收到首帧，请检查 UDP 媒体端口和防火墙");
        }
        Ok(if self.retries == 0 {
            Status::Connecting
        } else {
            Status::Reconnecting
        })
    }
    pub fn release(&self) {
        if let Some(c) = &self.link {
            c.deferred_keys.take();
            c.input.release_all();
        }
    }
    fn input(&self) -> Option<&InputSender> {
        self.link
            .as_ref()
            .filter(|link| self.visible && link.presented.load(Relaxed))
            .map(|l| l.input.as_ref())
    }
    /// Borrowed HCURSOR. The active link owns all native cursor handles.
    pub fn cursor(&mut self) -> Option<isize> {
        self.input()?;
        let v = self.shared.stream_size.load(Relaxed);
        let video = ((v >> 32) as u32, v as u32);
        if video.0 == 0 || video.1 == 0 {
            return None;
        }
        let r = renderer::fit_exact(self.shared.size(), video);
        let scale = (r.right - r.left) as f32 / video.0 as f32;
        let link = self.link.as_mut()?;
        link.cursors
            .get(link.cursor_id, scale)
            .map(|cursor| cursor.0 as isize)
    }
    pub fn key(&self, code: u16, down: bool) {
        if let Some(i) = self.input() {
            if let Some(link) = &self.link {
                if let Some(keys) = link.deferred_keys.borrow_mut().as_mut() {
                    keys.push((code, down));
                    return;
                }
            }
            i.key(code, down)
        }
    }
    pub fn scroll(&self, x: i16, y: i16) {
        if let Some(i) = self.input() {
            i.scroll(
                x,
                y,
                if x % 120 == 0 && y % 120 == 0 {
                    proto::ScrollKind::Wheel
                } else {
                    proto::ScrollKind::Fingers
                },
            );
        }
    }
    pub fn pointer(&self, x: i32, y: i32, button: Option<(u8, bool)>) {
        let Some(i) = self.input() else { return };
        if self.game {
            if let Some((b, d)) = button {
                i.mouse_button_here(b, d)
            }
            return;
        }
        let v = self.shared.stream_size.load(Relaxed);
        if v == 0 {
            return;
        }
        let r = renderer::fit_exact(self.shared.size(), ((v >> 32) as u32, v as u32));
        let scale = |p: i32, a: i32, b: i32| {
            (((p - a) as i64 * 65535) / (b - a - 1).max(1) as i64).clamp(0, 65535) as u16
        };
        let (x, y) = (scale(x, r.left, r.right), scale(y, r.top, r.bottom));
        if let Some((b, d)) = button {
            i.mouse_button(b, d, x, y)
        } else {
            i.mouse_move(x, y)
        }
    }
}
impl Drop for Viewer {
    fn drop(&mut self) {
        self.release();
        self.shared.quit.store(true, Relaxed);
    }
}
