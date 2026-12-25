use anyhow::Result;
use std::sync::Mutex;
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::*;
static MF_INIT_LOCK: Mutex<()> = Mutex::new(());
include!("guards.rs");

pub mod clipboard;
pub mod clipfiles;
pub mod shell;

fn log_crumb(line: &str) {
    crate::host::log(line);
}
