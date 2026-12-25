mod audio;
mod capture;
mod clipboard;
mod cursor;
mod display_off;
mod displays;
mod encoder;
mod hdr;
mod input;
mod mouse;
mod nvenc;
pub(crate) mod platform;
mod power;
mod privacy;
mod qsv;
mod qsv_sys;
mod reason;
mod vdisplay;
mod worker;

use crate::{files, win::shell};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

// Only the installed desktop application can manage its Windows service.
fn system_mode() -> bool {
    false
}
mod desktop {
    pub fn follow() -> bool {
        false
    }
    pub fn follow_every(_: std::time::Duration) -> bool {
        false
    }
}

pub(crate) fn log(message: impl AsRef<str>) {
    uulan_host_core::log(message);
}

fn user_save_dir() -> PathBuf {
    shell::save_dir()
}
pub(super) fn user_stage() -> PathBuf {
    files::stage_root(&shell::user_temp(None).join("mxterm-host"))
}
fn as_user() -> Result<Box<dyn std::any::Any>, String> {
    Ok(Box::new(()))
}
fn browse() -> Arc<files::Browse> {
    Arc::new(files::Browse {
        places: Box::new(|| shell::browse_places(None)),
        access: Box::new(as_user),
    })
}
fn reveal(p: &Path) {
    shell::reveal(p)
}
fn newly_copied_files() -> Vec<PathBuf> {
    if crate::win::clipboard::has_files() {
        shell::read_clipboard_files(Duration::from_millis(50)).unwrap_or_default()
    } else {
        Vec::new()
    }
}
fn copied_files() -> Result<Vec<PathBuf>, String> {
    use shell::ClipRead;
    shell::read_clipboard_files(Duration::from_secs(1)).map_err(|e| match e {
        ClipRead::NotOnDisk => "剪贴板中的文件不在磁盘上。".into(),
        ClipRead::NoFiles => "请先在远程电脑上复制文件。".into(),
        ClipRead::Busy => "剪贴板正忙，请重试。".into(),
        ClipRead::Unreadable(e) => format!("无法读取剪贴板文件，错误码 0x{:08X}。", e.code().0),
    })
}
