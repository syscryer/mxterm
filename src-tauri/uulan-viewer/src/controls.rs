//! Session-local commands. Never write the upstream client's preferences.
use super::*;
use session_ui::{Cmd, Entry, MenuKind};

// InputSender::privacy automatically syncs config::PRIVACY_IMAGE for *every*
// non-off mode, even display power-off. Keep the user's picture separate so
// only an explicit cover action can publish it.
fn picture_path() -> Result<std::path::PathBuf, String> {
    Ok(config::data_dir()
        .ok_or("无法定位隐私屏目录")?
        .join("cover-image"))
}
fn picture_bytes(path: &std::path::Path) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let mut data = Vec::new();
    std::fs::File::open(path)
        .and_then(|file| {
            file.take(config::PRIVACY_IMAGE_MAX + 1)
                .read_to_end(&mut data)
        })
        .map_err(|e| format!("无法读取隐私屏图片：{e}"))?;
    if data.len() as u64 > config::PRIVACY_IMAGE_MAX {
        return Err("隐私屏图片超过 64 MiB".into());
    }
    if config::picture_kind(&data).is_none() {
        return Err("请选择 PNG、JPEG、BMP、GIF 或 TIFF 图片".into());
    }
    Ok(data)
}
fn preview(data: &[u8]) -> Result<Vec<u8>, String> {
    let _com = ComGuard::init();
    unsafe { clipboard::wic::sized_png(data, Some(256)) }
        .map_err(|_| "隐私屏图片无法解码，请换一张图片".to_owned())
}

pub fn cover_preview() -> Result<Option<Vec<u8>>, String> {
    let path = picture_path()?;
    if !path.try_exists().map_err(|e| e.to_string())? {
        return Ok(None);
    }
    preview(&picture_bytes(&path)?).map(Some)
}

pub fn store_cover(path: Option<&std::path::Path>) -> Result<Option<Vec<u8>>, String> {
    save_cover(&picture_path()?, path)
}

fn save_cover(
    dst: &std::path::Path,
    path: Option<&std::path::Path>,
) -> Result<Option<Vec<u8>>, String> {
    use std::io::Write;
    let bytes = path.map(picture_bytes).transpose()?;
    if let Some(data) = &bytes {
        preview(data)?;
        let dir = dst.parent().ok_or("无法定位隐私屏目录")?;
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        tmp.write_all(data).map_err(|e| e.to_string())?;
        tmp.persist(dst).map_err(|e| e.to_string())?;
    } else if dst.try_exists().map_err(|e| e.to_string())? {
        std::fs::remove_file(dst).map_err(|e| e.to_string())?;
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_cover_does_not_replace_a_valid_image() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("image.png");
        let dst = dir.path().join("cover-image");
        let data = include_bytes!("../../icons/Square310x310Logo.png");
        std::fs::write(&src, data).unwrap();
        save_cover(&dst, Some(&src)).unwrap();
        let png = preview(&std::fs::read(&dst).unwrap()).unwrap();
        assert!(png.starts_with(b"\x89PNG"));
        assert_eq!(u32::from_be_bytes(png[16..20].try_into().unwrap()), 256);
        std::fs::write(&src, &data[..10]).unwrap();
        assert!(save_cover(&dst, Some(&src)).is_err());
        assert_eq!(std::fs::read(&dst).unwrap(), data);
        save_cover(&dst, None).unwrap();
        assert!(!dst.exists());
    }
}

impl Viewer {
    pub fn take_copy(&mut self) -> Option<String> {
        self.link.as_mut()?.copied.take()
    }

    pub fn paste_deferred(&self) -> bool {
        self.link
            .as_ref()
            .is_some_and(|l| l.deferred_keys.borrow().is_some())
    }
    pub fn paste_key(&self, code: u16) -> bool {
        self.link.as_ref().is_some_and(|l| {
            l.clipboard
                && l.deferred_keys.borrow().is_none()
                && self
                    .input()
                    .is_some_and(|i| i.is_paste(code, l.stream.host_os))
        })
    }

    // The clipboard and key messages share the same ordered TCP queue.
    pub fn paste_text(&self, code: u16, text: &str) -> bool {
        if !self.paste_key(code)
            || text.is_empty()
            || text.contains('\0')
            || text.len() >= (1 << 20) - 17
        {
            return false;
        }
        if let Some(l) = &self.link {
            l.files.revoke_files();
            l.input.clipboard(text);
            l.deferred_keys.replace(Some(Vec::new()));
            return true;
        }
        false
    }

    // Hosts marshal clipboard writes to their UI thread. Queue the V and all
    // subsequent key events in order until the host has had a turn to apply it.
    pub fn flush_paste(&self) {
        if let Some(l) = &self.link {
            if l.files.waiting_for_media() {
                return;
            }
            if let Some(keys) = l.deferred_keys.take() {
                if let Some(i) = self.input() {
                    for (code, down) in keys {
                        i.key(code, down);
                    }
                }
            }
        }
    }

    pub fn audio_on(&self) -> bool {
        self.link.as_ref().is_some_and(|l| l.audio.is_some())
    }

    pub fn clipboard_on(&self) -> bool {
        self.link.as_ref().is_some_and(|l| l.clipboard)
    }

    pub fn menu(&self, kind: MenuKind) -> Vec<Entry> {
        let Some(link) = &self.link else {
            return vec![];
        };
        let state = session_ui::State {
            viewer: session_ui::Viewer::Windows,
            settings: &self.settings.video,
            stream: Some(&link.stream),
            resolution_overridden: false,
            hevc_available: self.hevc.load(Relaxed),
            hevc_444_available: self.hevc_444.load(Relaxed),
            fullscreen: false,
            game: self.game,
            privacy: self.privacy,
            transfers: link.files.progress.is_active(),
        };
        let mut entries = session_ui::menu(kind, &state);
        for entry in &mut entries {
            if let Entry::Sub {
                icon: Some(session_ui::Icon::PrivacyImage),
                items,
                ..
            } = entry
            {
                let present = picture_path().is_ok_and(|p| p.is_file());
                for item in items {
                    match item {
                        Entry::Item {
                            cmd: Some(Cmd::PickPrivacyImage),
                            label,
                            ..
                        } if present => *label = "更换图片…".into(),
                        Entry::Item {
                            cmd: Some(Cmd::ClearPrivacyImage),
                            enabled,
                            ..
                        } => *enabled = present,
                        _ => {}
                    }
                }
            }
        }
        entries
    }

    pub fn game(&self) -> bool {
        self.game
    }
    pub fn hide_cursor(&self) -> bool {
        self.game || self.link.as_ref().is_some_and(|l| l.cursor_in_video)
    }
    pub fn relative(&self, x: i32, y: i32) {
        if self.game {
            if let Some(i) = self.input() {
                i.mouse_relative(x, y)
            }
        }
    }

    pub fn privacy_picture(&self, path: Option<&std::path::Path>) -> Result<(), String> {
        let bytes = store_cover(path)?;
        if self.privacy.cover() {
            if let Some(i) = self.input() {
                i.send_privacy_image(bytes.as_deref())
            }
        }
        Ok(())
    }
    pub fn clipboard_label(&self) -> &'static str {
        match &self.link {
            Some(l) if !l.clipboard && self.settings.video.clipboard => "剪贴板同步（对端未启用）",
            Some(l) if l.clipboard && !l.files.clip => "剪贴板同步（仅文本）",
            Some(l) if l.clipboard && !l.files.bidir => "剪贴板同步（旧版兼容）",
            _ => "剪贴板同步",
        }
    }
    pub fn can_browse(&self) -> bool {
        self.link.as_ref().is_some_and(|l| l.files.browse_allowed)
    }

    pub fn command(&mut self, cmd: Cmd) {
        if self.input().is_none() {
            return;
        }
        let Some(link) = self.link.as_ref() else {
            return;
        };
        self.release();
        let settings = &mut self.settings.video;
        let reconnect = match cmd {
            Cmd::BrowseFiles | Cmd::PullFiles | Cmd::CancelFiles => {
                self.file_command(cmd);
                return;
            }
            Cmd::Privacy | Cmd::DisplayOff | Cmd::SuperScreen(_) => {
                let (mode, note) = match cmd {
                    Cmd::SuperScreen(index) => {
                        let Some((_, screen)) = uulan_core::session::SUPER_SCREENS.get(index)
                        else {
                            return;
                        };
                        self.privacy.super_screen(*screen)
                    }
                    Cmd::Privacy => self.privacy.toggle(proto::PRIVACY_MODE_COVER),
                    _ => self.privacy.toggle(proto::PRIVACY_MODE_DISPLAYS_OFF),
                };
                link.input.privacy(mode, self.privacy.screen);
                link.files.notify(note);
                if cmd == Cmd::Privacy
                    && mode == proto::PRIVACY_MODE_COVER
                    && link.stream.caps & proto::CAP_PRIVACY_IMAGE != 0
                {
                    if let Ok(path) = picture_path() {
                        if path.is_file() {
                            match picture_bytes(&path) {
                                Ok(data) => link.input.send_privacy_image(Some(&data)),
                                Err(e) => link.files.notify(format!("隐私屏使用黑屏，{e}")),
                            }
                        }
                    }
                }
                false
            }
            Cmd::Game => {
                self.game = !self.game;
                !settings.cursor_in_video
            }
            Cmd::Combo(index) => {
                if let Some(combo) = session_ui::combos(link.stream.host_os).get(index) {
                    link.input.combo(combo.scancodes);
                }
                false
            }
            Cmd::Refresh => {
                link.input.request_keyframe();
                false
            }
            Cmd::Display(index) => {
                let Some(d) = link.stream.displays.get(index) else {
                    return;
                };
                self.settings.display_id = d.id;
                d.id != link.stream.display_id
            }
            Cmd::Audio
            | Cmd::Toolbar
            | Cmd::CursorInVideo
            | Cmd::Clipboard
            | Cmd::Fps(_)
            | Cmd::Resolution(_)
            | Cmd::Quality(_)
            | Cmd::Codec(_)
            | Cmd::Regions
            | Cmd::Chroma444
            | Cmd::SwapCtrlCmd
            | Cmd::Vsync
            | Cmd::Stats => {
                match cmd {
                    Cmd::Fps(v) if v == settings.fps => return,
                    Cmd::Codec(v) if v == settings.codec => return,
                    Cmd::Quality(v) if v == settings.quality => return,
                    Cmd::Resolution(v) if v == settings.max_resolution => return,
                    _ => {}
                }
                let restart = session_ui::apply(cmd, settings, self.game).unwrap_or(false);
                if cmd == Cmd::Clipboard && !settings.clipboard {
                    link.files.revoke_files();
                }
                self.shared.vsync.store(settings.vsync, Relaxed);
                link.input.swap_ctrl_cmd.store(
                    link.stream.host_os == proto::OS_MAC && settings.swap_ctrl_cmd,
                    Relaxed,
                );
                restart
            }
            _ => return,
        };
        if cmd == Cmd::Stats {
            self.reset_stats();
        }
        if reconnect {
            self.renegotiate()
        }
    }
    pub(super) fn renegotiate(&mut self) {
        self.release();
        if let Some(old) = self.link.take() {
            old._closer.coming_back();
        }
        *self.shared.audio.lock().unwrap() = None;
        self.retry_at = Some(Instant::now());
        self.retries = 1;
    }

    pub(super) fn reset_stats(&mut self) {
        if let Some(link) = &mut self.link {
            link.stats.take();
            link.sample = Instant::now();
        }
    }

    pub fn stats_line(&mut self) -> Option<String> {
        if !self.visible || !self.settings.video.show_stats {
            return None;
        }
        let l = self.link.as_mut()?;
        let seconds = l.sample.elapsed().as_secs_f64();
        if seconds < 1.0 {
            return None;
        }
        let s = l.stats.take();
        l.sample = Instant::now();
        let size = self.shared.stream_size.load(Relaxed);
        Some(format!(
            "{}×{}  {}  {:.0} FPS  {:.1} Mbit/s  RTT {:.0} ms\n网络 {:.1} ms   排队 {:.1} ms   解码 {:.1} ms   显示 {:.1} ms   丢帧 {}   重传请求 {}",
            size >> 32,
            size as u32,
            session_ui::codec_name(l.stream.hevc,l.stream.chroma_444,l.stream.regions),
            s.rendered as f64 / seconds,
            s.bytes as f64 * 8e-6 / seconds,
            s.rtt_ms,
            s.net_avg_ms,s.queue_avg_ms,s.decode_avg_ms,s.present_avg_ms,s.dropped,s.nacks
        ))
    }
}
