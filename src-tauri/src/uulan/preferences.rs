//! Only profile overrides travel with a connection. Local defaults and files stay on this PC.
use crate::app_error::AppError;
use serde::{Deserialize, Serialize};
#[cfg(windows)]
use std::path::Path;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Defaults {
    pub audio: bool,
    pub chroma_444: bool,
    pub clipboard: bool,
    pub swap_ctrl_cmd: bool,
    pub fullscreen: bool,
    pub vsync: bool,
    pub cursor_in_video: bool,
    pub show_stats: bool,
    pub show_toolbar: bool,
}

impl Default for Defaults {
    fn default() -> Self {
        Self {
            audio: true,
            chroma_444: true,
            clipboard: true,
            swap_ctrl_cmd: true,
            fullscreen: false,
            vsync: false,
            cursor_in_video: false,
            show_stats: true,
            show_toolbar: true,
        }
    }
}

#[derive(Serialize)]
pub struct LocalFiles {
    directory: String,
    thumbnail: Option<String>,
    cover_error: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", tag = "kind", content = "path")]
pub enum Change {
    Directory(PathBuf),
    Cover(PathBuf),
    ClearCover,
}

#[cfg(windows)]
fn directory(app: &tauri::AppHandle) -> Result<PathBuf, AppError> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::new("uulan_data_dir", "无法定位 UULAN 设置目录。", e, true))?
        .join("uulan-viewer");
    mxterm_uulan_viewer::config::set_config_dir(dir.clone());
    Ok(dir)
}

#[cfg(windows)]
fn failure(error: impl ToString) -> AppError {
    AppError::new(
        "uulan_settings",
        "无法读写 UULAN 设置，请检查本机目录和文件权限。",
        error,
        true,
    )
}

#[cfg(windows)]
fn read_defaults(dir: &Path) -> Result<Defaults, AppError> {
    match std::fs::read(dir.join("defaults.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| {
            AppError::new(
                "uulan_defaults_invalid",
                "UULAN 默认设置文件格式错误，请检查 defaults.json。",
                e,
                true,
            )
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Defaults::default()),
        Err(e) => Err(failure(e)),
    }
}

#[cfg(windows)]
fn write_defaults(dir: &Path, value: &Defaults) -> Result<(), AppError> {
    std::fs::create_dir_all(dir).map_err(failure)?;
    let file = tempfile::NamedTempFile::new_in(dir).map_err(failure)?;
    serde_json::to_writer_pretty(file.as_file(), value).map_err(failure)?;
    file.persist(dir.join("defaults.json")).map_err(failure)?;
    Ok(())
}

#[cfg(windows)]
pub(crate) fn load(app: &tauri::AppHandle) -> Result<Defaults, AppError> {
    read_defaults(&directory(app)?)
}

#[tauri::command]
pub async fn uulan_defaults(
    app: tauri::AppHandle,
    window: tauri::Window,
    value: Option<Defaults>,
) -> Result<Defaults, AppError> {
    if window.label() != "main" {
        return Err(AppError::new(
            "uulan_window",
            "请在主窗口管理设置。",
            "main window required",
            false,
        ));
    }
    #[cfg(not(windows))]
    {
        let _ = (app, value);
        Err(super::unsupported())
    }
    #[cfg(windows)]
    {
        let dir = directory(&app)?;
        tauri::async_runtime::spawn_blocking(move || {
            if let Some(value) = value {
                write_defaults(&dir, &value)?;
                Ok(value)
            } else {
                read_defaults(&dir)
            }
        })
        .await
        .map_err(failure)?
    }
}

#[cfg(windows)]
fn local_files(change: Option<Change>) -> Result<LocalFiles, AppError> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use mxterm_uulan_viewer as viewer;
    let invalid = |message: String| AppError::new("uulan_local_files", &message, &message, true);
    let path = viewer::config::data_dir()
        .ok_or_else(|| failure("missing settings directory"))?
        .join("config.json");
    let mut directory = match std::fs::read(path) {
        Ok(bytes) => {
            serde_json::from_slice::<viewer::config::Config>(&bytes)
                .map_err(failure)?
                .save_dir
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(failure(e)),
    };
    match change {
        Some(Change::Directory(path)) => {
            viewer::set_directory(path.clone()).map_err(invalid)?;
            directory = path.to_string_lossy().into_owned();
        }
        Some(Change::Cover(path)) => {
            if !path.is_absolute() || !path.is_file() {
                return Err(invalid("请选择本机图片文件".into()));
            }
            viewer::store_cover(Some(&path)).map_err(invalid)?;
        }
        Some(Change::ClearCover) => {
            viewer::store_cover(None).map_err(invalid)?;
        }
        None => {}
    }
    let (thumbnail, cover_error) = match viewer::cover_preview() {
        Ok(preview) => (preview.map(|bytes| STANDARD.encode(bytes)), None),
        Err(e) => (None, Some(e)),
    };
    Ok(LocalFiles {
        directory,
        thumbnail,
        cover_error,
    })
}

#[tauri::command]
pub async fn uulan_local_files(
    app: tauri::AppHandle,
    window: tauri::Window,
    change: Option<Change>,
) -> Result<LocalFiles, AppError> {
    if window.label() != "main" {
        return Err(AppError::new(
            "uulan_window",
            "请在主窗口管理设置。",
            "main window required",
            false,
        ));
    }
    #[cfg(not(windows))]
    {
        let _ = (app, change);
        Err(super::unsupported())
    }
    #[cfg(windows)]
    {
        directory(&app)?;
        tauri::async_runtime::spawn_blocking(move || local_files(change))
            .await
            .map_err(failure)?
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::connections::UulanConfig;
    #[test]
    fn profile_switches_override_only_selected_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let mut prefs = read_defaults(dir.path()).unwrap();
        let profile = UulanConfig::default();
        let v = profile.video(&prefs);
        assert!(
            v.audio
                && v.clipboard
                && v.chroma_444
                && v.show_stats
                && v.show_toolbar
                && v.swap_ctrl_cmd
        );
        assert!(!v.fullscreen && !v.vsync && !v.cursor_in_video);
        prefs.audio = false;
        prefs.clipboard = false;
        prefs.fullscreen = true;
        prefs.show_toolbar = false;
        prefs.swap_ctrl_cmd = false;
        prefs.cursor_in_video = true;
        prefs.vsync = true;
        write_defaults(dir.path(), &prefs).unwrap();
        assert_eq!(prefs, read_defaults(dir.path()).unwrap());
        let stored = serde_json::to_string(&profile).unwrap();
        assert!(!stored.contains("audio") && !stored.contains("chroma_444"));
        let inherited: UulanConfig = serde_json::from_str(&stored).unwrap();
        let v = inherited.video(&prefs);
        assert!(
            !v.audio
                && !v.clipboard
                && v.fullscreen
                && !v.show_toolbar
                && !v.swap_ctrl_cmd
                && v.cursor_in_video
                && v.vsync
        );
        let custom: UulanConfig = serde_json::from_str(
            r#"{"audio":true,"chroma_444":false,"show_stats":false,"fullscreen":false}"#,
        )
        .unwrap();
        let v = custom.video(&prefs);
        assert!(v.audio && !v.chroma_444 && !v.show_stats && !v.fullscreen && !v.clipboard);
        assert_eq!(prefs, read_defaults(dir.path()).unwrap());
        std::fs::write(dir.path().join("defaults.json"), b"invalid").unwrap();
        assert_eq!(
            read_defaults(dir.path()).unwrap_err().code,
            "uulan_defaults_invalid"
        );
    }
}
