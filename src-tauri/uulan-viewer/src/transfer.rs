//! Session-owned file channel. Nothing reads the local clipboard until the paste gesture.
use super::*;
use files::{ClipFiles, Dir, FileEvent, FileLink, Purpose, Shelf, Transfers, MAX_CLIP_IMAGE};
use session_ui::Cmd;
use std::{io::Write, net::SocketAddr, path::PathBuf};
use uulan_core::clip_watch::{ClipWatch, Copy, Do};

pub enum LocalPaste {
    Image(Vec<u8>),
    Bitmap(Vec<u8>),
    Files(Vec<PathBuf>, u32),
}

pub fn local_paste(window: isize) -> Result<Option<LocalPaste>, &'static str> {
    if clipfiles::is_our_seq(clipboard::sequence()) || clipfiles::is_writing() {
        return Ok(None);
    }
    if clipboard::has_files() {
        let paths =
            shell::read_clipboard_files(Duration::from_millis(40)).map_err(|e| match e {
                shell::ClipRead::Busy => "剪贴板被占用，请重试",
                shell::ClipRead::Unreadable(error) => {
                    eprintln!("[uulan] Cannot read file list: {:?}", error.code());
                    "无法读取复制的文件"
                }
                _ => "请先将文件保存到磁盘",
            })?;
        return Ok(Some(LocalPaste::Files(paths, clipboard::sequence())));
    }
    clipboard::get_image(HWND(window as *mut _), MAX_CLIP_IMAGE as usize)
        .map(|p| {
            p.map(|(png, data)| {
                if png {
                    LocalPaste::Image(data)
                } else {
                    LocalPaste::Bitmap(data)
                }
            })
        })
        .map_err(|_| "图片无法读取或超过 64 MiB，请用文件发送")
}

pub(super) unsafe fn still_focused(child: HWND) -> bool {
    use windows::Win32::UI::{Input::KeyboardAndMouse::GetFocus, WindowsAndMessaging::*};
    IsWindowVisible(child).as_bool()
        && GetFocus() == child
        && GetParent(child)
            .is_ok_and(|host| host == GetForegroundWindow() && !IsIconic(host).as_bool())
}

pub struct ClipboardImage {
    png: Vec<u8>,
    pixels: (u32, u32, Vec<u8>),
}

fn decode_image(png: Vec<u8>) -> Result<ClipboardImage, String> {
    let _com = ComGuard::init();
    let pixels = unsafe { clipboard::wic::decode_bgra(&png) }.map_err(|e| e.to_string())?;
    Ok(ClipboardImage { png, pixels })
}

pub fn receive_image(
    window: isize,
    image: ClipboardImage,
    expected: u32,
) -> Result<(), &'static str> {
    clipboard::set_image(HWND(window as *mut _), &image.png, image.pixels, expected)
        .map(|_| ())
        .map_err(|_| "图片无法写入剪贴板")
}

pub fn set_directory(path: PathBuf) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("请选择绝对路径".into());
    }
    if !path.is_dir() {
        return Err("请选择已存在的接收目录".into());
    }
    files::check_save_dir(&path).map_err(|e| format!("无法使用此目录：{e}"))?;
    let name = path.to_str().ok_or("目录名无法保存")?;
    config::Config::update(|c| c.save_dir = name.into());
    if config::Config::load().save_dir != name {
        return Err("接收目录保存失败".into());
    }
    Ok(())
}

pub fn choose(window: isize, cmd: Option<Cmd>) -> Vec<PathBuf> {
    let owner = HWND(window as *mut _);
    match cmd {
        None => shell::pick(owner, "选择接收目录", true, false),
        Some(Cmd::SendFiles) => shell::pick_files(owner, "发送文件"),
        Some(Cmd::SendFolder) => shell::pick_folders(owner, "发送文件夹"),
        Some(Cmd::PickPrivacyImage) => shell::pick_image(owner, "选择隐私屏图片")
            .into_iter()
            .collect(),
        _ => vec![],
    }
}

pub fn dropped(w: usize) -> Vec<PathBuf> {
    shell::dropped(w)
}

pub fn browser_key(hwnd: isize, message: u32, w: usize, l: isize) -> bool {
    browse::pre_translate(&windows::Win32::UI::WindowsAndMessaging::MSG {
        hwnd: HWND(hwnd as *mut _),
        message,
        wParam: WPARAM(w),
        lParam: LPARAM(l),
        ..Default::default()
    })
}

pub struct Download {
    folder: Arc<Mutex<String>>,
    channel: FileLink,
    title: String,
    notice: mpsc::Sender<String>,
}

impl Download {
    pub fn open(self, window: isize, colors: [u32; 5]) -> Result<(), String> {
        let [bg, field, text, dim, error] = colors.map(COLORREF);
        let brightness = |c: COLORREF| (c.0 & 255) + ((c.0 >> 8) & 255) + ((c.0 >> 16) & 255);
        let palette = BrowserColors {
            dark: brightness(field) < brightness(text),
            bg,
            field,
            text,
            dim,
            error,
        };
        let tx = self.notice;
        browse::open(
            HWND(window as *mut _),
            self.channel,
            &self.title,
            self.folder,
            palette,
            Box::new(move |label| {
                let _ = tx.send(format!("正在请求下载{label}…"));
            }),
        )
    }
}

enum Job {
    Send(Vec<PathBuf>),
    Pull,
    Browse,
    Announce(ClipFiles),
    Legacy(Vec<PathBuf>, u32),
    Remote(ClipFiles, u32),
}

struct Channel(FileLink);
impl Drop for Channel {
    fn drop(&mut self) {
        self.0.close()
    }
}

// FileLink sends the data independently of the control connection. A unique staged
// filename lets us match precisely the host's fetch completion to the pending V key.
struct Picture {
    file: tempfile::NamedTempFile,
    label: String,
}

fn prepare_image(png: &[u8], shelf: &Shelf) -> Result<(Picture, ClipFiles), &'static str> {
    if png.len() as u64 > MAX_CLIP_IMAGE || !png.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("图片格式错误或超过 64 MiB");
    }
    let mut file = tempfile::Builder::new()
        .prefix("mx-clip-")
        .suffix(".png")
        .tempfile()
        .map_err(|_| "无法暂存图片")?;
    file.write_all(png).map_err(|_| "无法写入临时图片")?;
    let mut clip = shelf.offer(vec![file.path().into()]);
    if clip.total != Some(png.len() as u64) || clip.tops.len() != 1 {
        return Err("无法读取临时图片");
    }
    clip.image = true;
    let label = clip.label();
    Ok((Picture { file, label }, clip))
}

struct Prepared {
    shelf: Arc<Shelf>,
    clip: ClipFiles,
    picture: Option<Picture>,
    watch: ClipWatch,
}

fn prepare(data: LocalPaste, mut watch: ClipWatch) -> Result<Prepared, &'static str> {
    let _com = ComGuard::init();
    let copy = match data {
        LocalPaste::Files(paths, _) => Copy::Files(paths),
        LocalPaste::Image(bytes) => Copy::Picture(
            clipboard::encode_image((true, bytes), MAX_CLIP_IMAGE as usize)
                .map_err(|_| "图片无法读取或超过 64 MiB")?,
        ),
        LocalPaste::Bitmap(bytes) => Copy::Picture(
            clipboard::encode_image((false, bytes), MAX_CLIP_IMAGE as usize)
                .map_err(|_| "图片无法编码或超过 64 MiB")?,
        ),
    };
    // Publish only a finished offer. A focus change drops the receiver, so even
    // a long folder walk cannot put new paths onto the session's live shelf.
    let shelf = Arc::new(Shelf::default());
    let (picture, clip) = match watch.changed(copy) {
        Do::Files(paths) => {
            let count = paths.len();
            let clip = shelf.offer(paths);
            if clip.tops.is_empty() || clip.tops.len() != count {
                return Err("部分文件不可用，请重新复制");
            }
            (None, clip)
        }
        Do::Picture(png) | Do::PutBack(png) => {
            let (picture, clip) = prepare_image(&png, &shelf)?;
            (Some(picture), clip)
        }
        _ => return Err("无法同步剪贴板，请重新复制"),
    };
    if ClipFiles::decode_msg(&clip.encode()).as_ref() != Some(&clip) {
        return Err("文件列表过长，请分批复制");
    }
    Ok(Prepared {
        shelf,
        clip,
        picture,
        watch,
    })
}

struct Fetch {
    seq: Option<u32>,
    result: Receiver<Result<ClipboardImage, String>>,
}

fn receive_png(paths: Vec<PathBuf>) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let [path] = paths.as_slice() else {
        return Err("图片文件数量错误".into());
    };
    let result = (|| {
        let mut png = vec![];
        std::fs::File::open(path)?
            .take(MAX_CLIP_IMAGE + 1)
            .read_to_end(&mut png)?;
        Ok::<_, std::io::Error>(png)
    })();
    let _ = std::fs::remove_file(path);
    let png = result.map_err(|e| e.to_string())?;
    if png.len() as u64 > MAX_CLIP_IMAGE || !png.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("收到的图片格式错误或超过 64 MiB".into());
    }
    Ok(uulan_core::srgb::as_srgb(png))
}

pub(super) struct Exchange {
    addr: SocketAddr,
    token: u32,
    pub bidir: bool,
    pub clip: bool,
    pub browse_allowed: bool,
    channel: Option<Channel>,
    connecting: Option<Receiver<Result<Channel, String>>>,
    jobs: VecDeque<Job>,
    events: Option<Receiver<FileEvent>>,
    pub progress: Transfers,
    shelf: Arc<Shelf>,
    ole: clipfiles::OleClip,
    watch: ClipWatch,
    preparing: Option<Receiver<Result<Prepared, &'static str>>>,
    picture: Option<Picture>,
    fetch: Option<Fetch>,
    pub image: Option<(u32, ClipboardImage)>,
    pending: Option<Instant>,
    resume: Option<Instant>,
    pub download: Option<Download>,
    folder: Arc<Mutex<String>>,
    tx: mpsc::Sender<String>,
    rx: Receiver<String>,
}

impl Exchange {
    pub fn new(info: &net::SessionInfo) -> Self {
        let (tx, rx) = mpsc::channel();
        let note = tx.clone();
        Self {
            addr: info.addr,
            token: info.token,
            bidir: info.file_clip_bidir,
            clip: info.file_clip,
            browse_allowed: info.file_browse,
            channel: None,
            connecting: None,
            jobs: Default::default(),
            events: None,
            progress: Default::default(),
            shelf: Default::default(),
            watch: ClipWatch::new(info.file_clip_bidir),
            ole: clipfiles::OleClip::new(Arc::new(move |s| {
                let _ = note.send(s);
            })),
            preparing: None,
            picture: None,
            fetch: None,
            image: None,
            pending: None,
            resume: None,
            download: None,
            folder: Default::default(),
            tx,
            rx,
        }
    }
    pub fn hidden(&mut self) {
        self.blur();
        self.ole.withdraw();
        browse::close(&self.folder);
    }
    pub fn blur(&mut self) {
        self.cancel_paste();
        self.download = None;
        self.jobs.retain(|j| !matches!(j, Job::Browse));
        // Invalidate queued writes but keep the already published virtual files usable
        // when the user focuses Explorer to paste them.
        self.remote_reset();
        // Once announced, a file may still be read in multiple stream windows.
        // A blur cancels pending input, not an existing file transfer.
        self.watch.reset();
    }
    pub fn remote_reset(&mut self) {
        // One outstanding fetch per session. Drain superseded results for file
        // cleanup and retain at most the newest pending remote offer.
        if let Some(fetch) = &mut self.fetch {
            fetch.seq = None;
        }
        self.image = None;
        self.jobs.retain(|j| !matches!(j, Job::Remote(..)));
        self.ole.cancel_pending();
    }
    pub(super) fn revoke_files(&self) {
        self.shelf.clear();
    }
    pub fn waiting_for_media(&self) -> bool {
        self.pending.is_some()
    }
    pub fn cancel_paste(&mut self) {
        self.jobs
            .retain(|j| !matches!(j, Job::Announce(_) | Job::Legacy(..)));
        self.preparing = None;
        self.picture = None;
        self.pending = None;
        self.resume = None;
    }
    pub fn notify(&self, text: impl Into<String>) {
        let _ = self.tx.send(text.into());
    }
    pub fn note(&self) -> Option<String> {
        self.rx.try_iter().last()
    }
    pub fn remote_text(&mut self) {
        self.remote_reset();
        self.ole.invalidate();
        self.watch.remote_text();
    }
    pub fn remote(&mut self, clip: ClipFiles) {
        if clip.tops.is_empty() {
            self.ole.withdraw();
        }
        self.remote_reset();
        if !self.clip || clip.tops.is_empty() {
            return;
        }
        if clip.image && (!self.bidir || clip.total.is_none()) {
            self.notify("对端未提供有效的图片信息");
            return;
        }
        if clip.image && clip.total.is_some_and(|v| v > MAX_CLIP_IMAGE) {
            self.notify("远端图片超过 64 MiB");
            return;
        }
        self.jobs
            .push_back(Job::Remote(clip, clipboard::sequence()));
    }
    fn paste(&mut self, data: LocalPaste) -> Result<bool, &'static str> {
        if !self.clip {
            return Err("对端未启用图片和文件剪贴板");
        }
        self.remote_reset();
        self.shelf.clear();
        if !self.bidir {
            if let LocalPaste::Files(paths, seq) = data {
                self.jobs.push_back(Job::Legacy(paths, seq));
                return Ok(false);
            }
            return Err("对端不支持图片粘贴，请更新被控端");
        }
        let mut watch = ClipWatch::new(self.bidir);
        std::mem::swap(&mut self.watch, &mut watch);
        let (tx, rx) = mpsc::channel();
        thread::Builder::new()
            .name("uulan-prepare".into())
            .spawn(move || {
                let _ = tx.send(prepare(data, watch));
            })
            .map_err(|_| "无法准备剪贴板")?;
        self.preparing = Some(rx);
        self.pending = Some(Instant::now());
        Ok(true)
    }
    fn connect(&mut self) -> Result<(), String> {
        let (addr, token) = (self.addr, self.token);
        let (tx, rx) = mpsc::channel();
        let (ev, events) = mpsc::channel();
        thread::Builder::new()
            .name("uulan-files".into())
            .spawn(move || {
                let dest = Arc::new(|purpose| match purpose {
                    Purpose::Save => shell::save_dir(),
                    p => files::default_dest(p),
                });
                let r = FileLink::connect(
                    addr,
                    token,
                    dest,
                    Arc::new(move |e| {
                        let _ = ev.send(e);
                    }),
                )
                .map(Channel)
                .map_err(|e| format!("{e:#}"));
                let _ = tx.send(r);
            })
            .map_err(|e| e.to_string())?;
        self.connecting = Some(rx);
        self.events = Some(events);
        Ok(())
    }
    fn run(
        &mut self,
        job: Job,
        link: &FileLink,
        input: &InputSender,
        host: &str,
    ) -> Result<(), String> {
        match job {
            Job::Send(paths) => {
                if !link.send(paths) {
                    return Err("发送失败，文件连接已断开".into());
                }
            }
            Job::Pull => input.file_pull(),
            Job::Browse => {
                self.download = Some(Download {
                    folder: self.folder.clone(),
                    channel: link.clone(),
                    title: format!("从「{host}」下载"),
                    notice: self.tx.clone(),
                });
            }
            Job::Announce(clip) => {
                link.set_shelf(self.shelf.clone());
                input.clipboard_files(&clip);
                if !clip.image {
                    self.resume = Some(Instant::now() + Duration::from_millis(80));
                }
            }
            Job::Legacy(paths, seq) => match link.paste(paths, seq.into()) {
                files::PasteStart::Busy => self.notify("文件正在传输，完成后自动粘贴"),
                files::PasteStart::Closed => return Err("文件连接已断开".into()),
                _ => {}
            },
            Job::Remote(clip, seq) if seq == clipboard::sequence() => {
                if clip.image {
                    let incoming = link.fetch_clip(clip.id);
                    let (tx, result) = mpsc::channel();
                    thread::Builder::new()
                        .name("uulan-picture".into())
                        .spawn(move || {
                            let image = incoming
                                .recv_timeout(Duration::from_secs(60))
                                .map_err(|_| "图片传输超时或已断开".to_string())
                                .and_then(|r| r)
                                .and_then(receive_png)
                                .and_then(decode_image);
                            let _ = tx.send(image);
                        })
                        .map_err(|e| e.to_string())?;
                    self.fetch = Some(Fetch {
                        seq: Some(seq),
                        result,
                    });
                } else {
                    self.watch.remote_files();
                    self.ole
                        .offer(clip, clipfiles::ClipLink::Ready(link.clone()));
                }
            }
            Job::Remote(..) => {}
        }
        Ok(())
    }
    fn event(&mut self, event: FileEvent) -> Result<(), String> {
        if let FileEvent::Closed(reason) = event {
            self.channel = None;
            return Err(format!("文件连接已断开：{reason}"));
        }
        if let Some(p) = &self.picture {
            match &event {
                FileEvent::Done {
                    dir: Dir::Send,
                    label,
                    purpose: Purpose::Fetch(_),
                    total,
                    ..
                } if *label == p.label => {
                    if p.file.as_file().metadata().map(|m| m.len()).ok() != Some(*total) {
                        return Err("图片未完整发送".into());
                    }
                    self.picture = None;
                    // The host applies PNG on its UI thread after fetching. There is no clipboard ACK.
                    self.resume = Some(Instant::now() + Duration::from_millis(160));
                    return Ok(());
                }
                FileEvent::Failed {
                    dir: Dir::Send,
                    label,
                    ..
                }
                | FileEvent::Cancelled {
                    dir: Dir::Send,
                    label,
                    ..
                } if *label == p.label => return Err("图片传输未完成，已取消粘贴".into()),
                FileEvent::Preparing {
                    label,
                    dir: Dir::Send,
                    ..
                }
                | FileEvent::Progress {
                    label,
                    dir: Dir::Send,
                    ..
                } if *label == p.label => return Ok(()),
                _ => {}
            }
        }
        self.progress.apply(&event);
        if !event.is_progress() {
            if let Some(msg) = event.message() {
                self.notify(msg)
            }
        }
        Ok(())
    }
    fn tick(&mut self, input: &InputSender, host: &str) -> Result<bool, String> {
        for _ in 0..128 {
            let Some(event) = self.events.as_ref().and_then(|ev| ev.try_recv().ok()) else {
                break;
            };
            self.event(event)?;
        }
        if let Some(rx) = &self.connecting {
            match rx.try_recv() {
                Ok(result) => {
                    self.connecting = None;
                    let ch = result?;
                    ch.0.set_shelf(self.shelf.clone());
                    self.channel = Some(ch);
                }
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.connecting = None;
                    return Err("文件连接线程已退出".into());
                }
                _ => {}
            }
        }
        if let Some(rx) = &self.preparing {
            match rx.try_recv() {
                Ok(Ok(prepared)) => {
                    self.preparing = None;
                    self.picture = prepared.picture;
                    self.watch = prepared.watch;
                    self.shelf = prepared.shelf;
                    self.jobs.push_back(Job::Announce(prepared.clip));
                }
                Ok(Err(e)) => return Err(e.into()),
                Err(mpsc::TryRecvError::Disconnected) => return Err("准备剪贴板失败".into()),
                Err(mpsc::TryRecvError::Empty) => {}
            }
        }
        if !self.jobs.is_empty() {
            if let Some(ch) = &self.channel {
                let link = ch.0.clone();
                for _ in 0..self.jobs.len() {
                    let Some(job) = self.jobs.pop_front() else {
                        break;
                    };
                    if self.fetch.is_some() && matches!(&job, Job::Remote(clip, _) if clip.image) {
                        self.jobs.push_back(job);
                        continue;
                    }
                    self.run(job, &link, input, host)?
                }
            } else if self.connecting.is_none() {
                self.connect()?
            }
        }
        if let Some(f) = &self.fetch {
            match f.result.try_recv() {
                Ok(result) => {
                    if let Some(seq) = f.seq.filter(|&seq| seq == clipboard::sequence()) {
                        match result {
                            Ok(image) => {
                                self.watch.remote_picture(&image.png);
                                self.image = Some((seq, image));
                            }
                            Err(e) => self.notify(format!("接收图片失败：{e}")),
                        }
                    }
                    self.fetch = None;
                }
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.notify("图片接收线程已退出");
                    self.fetch = None;
                }
                _ => {}
            }
        }
        if self
            .pending
            .is_some_and(|at| at.elapsed() > Duration::from_secs(60))
        {
            return Err("粘贴超时，请重试".into());
        }
        if self.resume.is_some_and(|at| at <= Instant::now()) {
            self.cancel_paste();
            return Ok(true);
        }
        Ok(false)
    }
}
impl Drop for Exchange {
    fn drop(&mut self) {
        self.shelf.clear();
        self.hidden();
    }
}

impl Link {
    pub(super) fn poll_files(&mut self, focused: bool) -> bool {
        if !focused || (self.deferred_keys.borrow().is_none() && self.files.pending.is_some()) {
            self.files.cancel_paste();
        }
        match self.files.tick(&self.input, &self.stream.host_name) {
            Ok(ready) => ready && focused,
            Err(why) => {
                if self.files.pending.is_some() {
                    self.deferred_keys.take();
                    self.input.release_all();
                }
                self.files.notify(why);
                self.files.cancel_paste();
                if self
                    .files
                    .channel
                    .as_ref()
                    .is_some_and(|ch| !ch.0.is_closed())
                    || self.files.connecting.is_some()
                {
                    return false;
                }
                self.files.jobs.clear();
                self.files.progress.clear();
                self.files.channel = None;
                self.files.events = None;
                self.files.connecting = None;
                self.files.hidden();
                false
            }
        }
    }
}

impl Viewer {
    pub fn paste_media(&mut self, code: u16, copy: LocalPaste) -> Result<bool, &'static str> {
        if !self.paste_key(code) {
            return Err("剪贴板同步不可用");
        }
        let l = self.link.as_mut().unwrap();
        let wait = l.files.paste(copy)?;
        if wait {
            l.deferred_keys.replace(Some(vec![]));
        }
        Ok(wait)
    }
    pub fn take_image(&mut self) -> Option<(u32, ClipboardImage)> {
        let (seq, png) = self.link.as_mut()?.files.image.take()?;
        (clipboard::sequence() == seq).then_some((seq, png))
    }
    pub fn send_paths(&mut self, paths: Vec<PathBuf>) {
        if let Some(l) = self
            .link
            .as_mut()
            .filter(|_| self.visible && !paths.is_empty())
        {
            l.files.notify("正在准备发送…");
            l.files.jobs.push_back(Job::Send(paths))
        }
    }
    pub fn take_download(&mut self) -> Option<Download> {
        self.link.as_mut()?.files.download.take()
    }
    pub fn take_notice(&self) -> Option<String> {
        self.link.as_ref()?.files.note()
    }
    pub fn transfer_rows(&self) -> Vec<(bool, String)> {
        self.link
            .as_ref()
            .map(|l| {
                l.files
                    .progress
                    .rows()
                    .into_iter()
                    .map(|row| {
                        let percent = row
                            .fraction
                            .map(|f| format!("{:.0}%  ", 100.0 * f))
                            .unwrap_or_default();
                        (
                            row.dir == Dir::Send,
                            format!("{percent}{}   {}", row.detail, row.title),
                        )
                    })
                    .collect()
            })
            .unwrap_or_default()
    }
    pub fn download_ready(&self) -> bool {
        self.link
            .as_ref()
            .is_some_and(|link| link.files.download.is_some())
    }
    pub fn cancel_transfer(&mut self, send: Option<bool>) {
        let Some(l) = self.link.as_mut() else { return };
        if send != Some(false) {
            l.files.revoke_files();
        }
        if let Some(ch) = &l.files.channel {
            for d in l.files.progress.dirs() {
                if send.is_none_or(|s| s == (d == Dir::Send)) && ch.0.cancel(d) {
                    l.files.progress.set_cancelling(d);
                }
            }
        }
    }
    pub(super) fn file_command(&mut self, cmd: Cmd) {
        let Some(l) = self.link.as_mut() else { return };
        match cmd {
            Cmd::CancelFiles => self.cancel_transfer(None),
            Cmd::BrowseFiles if l.files.browse_allowed => {
                l.files.notify("正在打开对方的文件…");
                l.files.jobs.push_back(Job::Browse)
            }
            Cmd::BrowseFiles => l
                .files
                .notify("对端暂不支持浏览文件，请使用接收对方复制的文件"),
            Cmd::PullFiles => l.files.jobs.push_back(Job::Pull),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, net::TcpListener, path::Path};

    const LIMIT: Duration = Duration::from_secs(8);
    const PNG: &[u8] = include_bytes!("../../icons/32x32.png");

    #[test]
    fn selecting_a_missing_folder_does_not_create_it() {
        let tmp = tempfile::tempdir().unwrap();
        let folder = tmp.path().join("missing");
        assert!(set_directory(folder.clone()).is_err());
        assert!(!folder.exists());
    }

    #[test]
    fn screenshot_dib_round_trips_with_windows_imaging() {
        let _com = ComGuard::init_sta();
        let mut dib = vec![0u8; 40];
        dib[0] = 40;
        dib[4] = 2;
        dib[8] = 1;
        dib[12] = 1;
        dib[14] = 32;
        dib.extend([0, 0, 255, 255, 0, 255, 0, 255]);
        let png = clipboard::encode_image((false, dib.clone()), MAX_CLIP_IMAGE as usize).unwrap();
        let (w, h, px) = decode_image(png).unwrap().pixels;
        assert_eq!((w, h), (2, 1));
        assert_eq!(px, &dib[40..]);
    }

    #[test]
    fn picture_paste_waits_for_the_host_to_fetch_before_releasing_v() {
        let tmp = tempfile::tempdir().unwrap();
        let dest = tmp.path().to_owned();
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let udp = std::net::UdpSocket::bind(("127.0.0.1", 0)).unwrap();
        let host = thread::spawn(move || {
            let (mut control, _) = listener.accept().unwrap();
            control.set_read_timeout(Some(LIMIT)).unwrap();
            assert_eq!(net::read_msg(&mut control).unwrap().0, proto::T_HELLO);
            let mut ack = vec![0, 42, 0, 0, 0];
            ack.extend(udp.local_addr().unwrap().port().to_le_bytes());
            ack.extend([
                64,
                1,
                240,
                0,
                60,
                0,
                0x80,
                0xbb,
                0,
                0,
                0,
                0x74,
                1,
                0,
                0,
                0,
                0,
                0,
                proto::OS_MAC,
            ]);
            net::write_msg(&mut control, proto::T_HELLO_ACK, &ack).unwrap();
            let (mut socket, _) = listener.accept().unwrap();
            let (ty, body) = net::read_msg(&mut socket).unwrap();
            assert_eq!(ty, proto::FILE_HELLO);
            assert_eq!(FileLink::hello_token(&body), Some(42));
            let link = Channel(
                FileLink::accept(socket, Arc::new(move |_| dest.clone()), Arc::new(|_| {}))
                    .unwrap(),
            );
            let (ty, bytes) = net::read_msg(&mut control).unwrap();
            assert_eq!(ty, proto::T_CLIPBOARD);
            let clip = ClipFiles::decode_msg(&bytes).unwrap();
            assert!(clip.image);
            thread::sleep(Duration::from_millis(300));
            control.set_nonblocking(true).unwrap();
            assert_eq!(
                control.peek(&mut [0; 1]).unwrap_err().kind(),
                std::io::ErrorKind::WouldBlock
            );
            control.set_nonblocking(false).unwrap();
            let paths = link
                .0
                .fetch_clip(clip.id)
                .recv_timeout(LIMIT)
                .unwrap()
                .unwrap();
            assert_eq!(fs::read(&paths[0]).unwrap(), PNG);
            let (ty, key) = net::read_msg(&mut control).unwrap();
            assert_eq!(ty, proto::T_KEY);
            assert_eq!(key, [0x2f, 0, 1]);
        });
        let params = config::Settings::default().to_params("", 0, None, false);
        let client = net::connect("127.0.0.1", port, &params).unwrap();
        let mut exchange = Exchange::new(&client.info);
        let sample = tmp.path().join("sample.txt");
        fs::write(&sample, b"sample").unwrap();
        let offer = exchange.shelf.offer(vec![sample]);
        let (sender, _events, receiver, _host_events) = pair(tmp.path());
        sender.0.set_shelf(exchange.shelf.clone());
        exchange.blur();
        let list = receiver.0.list_clip(offer.id, LIMIT).unwrap();
        let mut stream = receiver.0.open_clip_file(offer.id, 0, list[0].size);
        let mut buf = [0; 6];
        assert_eq!(stream.read(&mut buf[..3]).unwrap(), 3);
        exchange.blur();
        assert_eq!(stream.read(&mut buf[3..]).unwrap(), 3);
        assert_eq!(&buf, b"sample");
        exchange.revoke_files();
        assert!(receiver.0.list_clip(offer.id, LIMIT).is_err());
        assert!(exchange.paste(LocalPaste::Image(PNG.to_vec())).unwrap());
        let start = Instant::now();
        while !exchange.tick(&client.input, "demo").unwrap() {
            assert!(start.elapsed() < LIMIT);
            thread::sleep(Duration::from_millis(10));
        }
        assert!(start.elapsed() >= Duration::from_millis(450));
        client.input.key(0x2f, true);
        host.join().unwrap();
    }

    fn pair(dest: &Path) -> (Channel, Receiver<FileEvent>, Channel, Receiver<FileEvent>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let (htx, hrx) = mpsc::channel();
        let (vtx, vrx) = mpsc::channel();
        let host_dir = dest.join("host");
        let viewer_dir = dest.join("viewer");
        let host = thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            let (ty, body) = net::read_msg(&mut sock).unwrap();
            assert_eq!(ty, proto::FILE_HELLO);
            assert_eq!(FileLink::hello_token(&body), Some(42));
            Channel(
                FileLink::accept(
                    sock,
                    Arc::new(move |_| host_dir.clone()),
                    Arc::new(move |e| htx.send(e).unwrap_or_default()),
                )
                .unwrap(),
            )
        });
        let viewer = FileLink::connect(
            addr,
            42,
            Arc::new(move |_| viewer_dir.clone()),
            Arc::new(move |e| vtx.send(e).unwrap_or_default()),
        )
        .unwrap();
        (Channel(viewer), vrx, host.join().unwrap(), hrx)
    }
    fn done(rx: &Receiver<FileEvent>, dir: Dir) -> FileEvent {
        loop {
            match rx.recv_timeout(LIMIT).unwrap() {
                e @ FileEvent::Done { dir: d, .. } if d == dir => return e,
                FileEvent::Failed { why, .. } | FileEvent::Closed(why) => panic!("{why}"),
                _ => {}
            }
        }
    }
    #[test]
    fn png_fetch_reports_the_pending_picture_and_cleans_both_copies() {
        let tmp = tempfile::tempdir().unwrap();
        let (viewer, events, host, _) = pair(tmp.path());
        let shelf = Arc::new(Shelf::default());
        viewer.0.set_shelf(shelf.clone());
        assert!(prepare_image(b"not PNG", &shelf).is_err());
        let (picture, clip) = prepare_image(PNG, &shelf).unwrap();
        let path = picture.file.path().to_owned();
        assert!(clip.image);
        assert_eq!(ClipFiles::decode_msg(&clip.encode()), Some(clip.clone()));
        let files = host
            .0
            .fetch_clip(clip.id)
            .recv_timeout(LIMIT)
            .unwrap()
            .unwrap();
        assert_eq!(fs::read(&files[0]).unwrap(), PNG);
        let FileEvent::Done {
            label,
            total,
            purpose: Purpose::Fetch(_),
            ..
        } = done(&events, Dir::Send)
        else {
            panic!()
        };
        assert_eq!(label, picture.label);
        assert_eq!(total, PNG.len() as u64);
        drop(picture);
        assert!(!path.exists());
        let incoming = Arc::new(Shelf::default());
        host.0.set_shelf(incoming.clone());
        let clip = incoming.offer_image(PNG).unwrap();
        let files = viewer
            .0
            .fetch_clip(clip.id)
            .recv_timeout(LIMIT)
            .unwrap()
            .unwrap();
        let path = files[0].clone();
        assert_eq!(
            receive_png(files).unwrap(),
            uulan_core::srgb::as_srgb(PNG.to_vec())
        );
        assert!(!path.exists());
    }

    #[test]
    fn sending_a_folder_and_cancelling_does_not_break_the_link() {
        let tmp = tempfile::tempdir().unwrap();
        let (viewer, vrx, host, hrx) = pair(tmp.path());
        let dir = tmp.path().join("batch");
        fs::create_dir(&dir).unwrap();
        fs::File::create(dir.join("large.bin"))
            .unwrap()
            .set_len(128 << 20)
            .unwrap();
        assert!(viewer.0.send(vec![dir.clone()]));
        assert!(matches!(
            vrx.recv_timeout(LIMIT).unwrap(),
            FileEvent::Preparing { dir: Dir::Send, .. }
                | FileEvent::Progress { dir: Dir::Send, .. }
        ));
        assert!(viewer.0.cancel(Dir::Send));
        loop {
            match vrx.recv_timeout(LIMIT).unwrap() {
                FileEvent::Cancelled { dir: Dir::Send, .. } => break,
                FileEvent::Preparing { .. } | FileEvent::Progress { .. } => {}
                _ => panic!("expected cancellation"),
            }
        }
        fs::remove_file(dir.join("large.bin")).unwrap();
        fs::write(dir.join("small.txt"), b"ok").unwrap();
        assert!(viewer.0.send(vec![dir]));
        let FileEvent::Done { items, .. } = done(&hrx, Dir::Recv) else {
            panic!()
        };
        assert_eq!(fs::read(items[0].join("small.txt")).unwrap(), b"ok");
        assert!(!host.0.is_closed());
    }

    #[test]
    fn browse_download_virtual_stream_and_legacy_paste() {
        let tmp = tempfile::tempdir().unwrap();
        let (viewer, events, host, remote) = pair(tmp.path());
        let source = tmp.path().join("source");
        fs::create_dir(&source).unwrap();
        let path = source.join("demo.txt");
        fs::write(&path, b"sample").unwrap();
        host.0.set_browse(Arc::new(files::Browse::plain(move || {
            vec![files::place("demo", &source, files::EntryKind::Place).unwrap()]
        })));
        let root = viewer.0.list_dir("", false, LIMIT).unwrap();
        let listing = viewer
            .0
            .list_dir(&root.entries[0].path, false, LIMIT)
            .unwrap();
        assert_eq!(listing.entries[0].name, "demo.txt");
        assert!(viewer.0.download(vec![listing.entries[0].path.clone()]));
        let FileEvent::Done { items, .. } = done(&events, Dir::Recv) else {
            panic!()
        };
        assert_eq!(fs::read(&items[0]).unwrap(), b"sample");
        let shelf = Arc::new(Shelf::default());
        host.0.set_shelf(shelf.clone());
        let clip = shelf.offer(vec![path.clone()]);
        let list = viewer.0.list_clip(clip.id, LIMIT).unwrap();
        let mut stream = viewer.0.open_clip_file(clip.id, 0, list[0].size);
        let mut buf = [0; 6];
        assert_eq!(stream.read(&mut buf).unwrap(), 6);
        assert_eq!(&buf, b"sample");
        // Request Explorer's real OLE formats without writing to the system clipboard.
        let _com = ComGuard::init_sta();
        let obj = clipfiles::DataObject::new(
            clip.clone(),
            clipfiles::ClipLink::Ready(viewer.0.clone()),
            Arc::new(|_| {}),
        );
        let formats = obj.formats();
        let data: windows::Win32::System::Com::IDataObject = obj.into();
        unsafe {
            use windows::Win32::System::Ole::ReleaseStgMedium;
            let mut descriptor = data.GetData(&formats[0]).unwrap();
            ReleaseStgMedium(&mut descriptor);
            let mut content = formats[1];
            content.lindex = 0;
            let mut medium = data.GetData(&content).unwrap();
            let mut bytes = [0u8; 6];
            let mut n = 0;
            medium
                .u
                .pstm
                .as_ref()
                .unwrap()
                .Read(bytes.as_mut_ptr().cast(), 6, Some(&mut n))
                .ok()
                .unwrap();
            ReleaseStgMedium(&mut medium);
            assert_eq!(n, 6);
            assert_eq!(&bytes, b"sample");
        }
        shelf.clear();
        assert!(viewer.0.list_clip(clip.id, LIMIT).is_err());
        assert!(matches!(
            viewer.0.paste(vec![path], 1),
            files::PasteStart::Sending
        ));
        assert!(matches!(
            done(&remote, Dir::Recv),
            FileEvent::Done {
                purpose: Purpose::Paste,
                ..
            }
        ));
    }
}
