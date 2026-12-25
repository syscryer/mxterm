//! UULAN device discovery, video estimates, local preferences and temporary hosting.
use crate::{app_error::AppError, connections::UulanConfig};
use serde::Serialize;
pub(crate) mod host;
pub(crate) mod preferences;

#[cfg(windows)]
mod tailscale;

#[derive(Serialize)]
pub struct Display {
    id: u32,
    name: String,
    width: u16,
    height: u16,
    main: bool,
}

#[derive(Serialize)]
pub struct Device {
    host: String,
    port: u16,
    name: String,
    os: &'static str,
    via: &'static str,
    remote_via: &'static str,
    displays: Vec<Display>,
}

#[derive(Serialize)]
pub struct Estimate {
    width: u32,
    height: u32,
    bitrate_kbps: u32,
}

#[cfg(windows)]
impl UulanConfig {
    pub fn video(&self, defaults: &preferences::Defaults) -> mxterm_uulan_viewer::config::Settings {
        use crate::connections::{UulanQuality as Q, UulanResolution as R};
        use mxterm_uulan_viewer::config::{CodecPref, Quality, Resolution, Settings};
        Settings {
            max_resolution: match self.resolution {
                R::Native => Resolution::Native,
                R::R720 => Resolution::R720,
                R::R1080 => Resolution::R1080,
                R::R1440 => Resolution::R1440,
                R::R1800 => Resolution::R1800,
                R::R1944 => Resolution::R1944,
                R::R2160 => Resolution::R2160,
            },
            quality: match self.quality {
                Q::Smooth => Quality::Smooth,
                Q::High => Quality::High,
                Q::Ultra => Quality::Ultra,
                Q::Original => Quality::Original,
                Q::Custom => Quality::Custom,
            },
            fps: self.fps,
            custom_mbps: self.custom_mbps,
            codec: if self.h264 {
                CodecPref::H264
            } else if self.hevc {
                CodecPref::Hevc
            } else {
                CodecPref::Auto
            },
            regions: true,
            audio: self.audio.unwrap_or(defaults.audio),
            chroma_444: self.chroma_444.unwrap_or(defaults.chroma_444),
            clipboard: self.clipboard.unwrap_or(defaults.clipboard),
            swap_ctrl_cmd: self.swap_ctrl_cmd.unwrap_or(defaults.swap_ctrl_cmd),
            fullscreen: self.fullscreen.unwrap_or(defaults.fullscreen),
            vsync: self.vsync.unwrap_or(defaults.vsync),
            cursor_in_video: self.cursor_in_video.unwrap_or(defaults.cursor_in_video),
            show_stats: self.show_stats.unwrap_or(defaults.show_stats),
            show_toolbar: self.show_toolbar.unwrap_or(defaults.show_toolbar),
            ..Default::default()
        }
    }
}

#[cfg(not(windows))]
fn unsupported() -> AppError {
    AppError::new(
        "uulan_platform_unsupported",
        "请在 Windows 桌面版使用 UULAN。",
        "Windows only",
        true,
    )
}

#[tauri::command]
pub fn uulan_estimate(
    config: UulanConfig,
    native: Option<(u16, u16)>,
) -> Result<Estimate, AppError> {
    config.validate()?;
    #[cfg(not(windows))]
    {
        let _ = native;
        Err(unsupported())
    }
    #[cfg(windows)]
    {
        let settings = config.video(&preferences::Defaults::default());
        let native = native
            .filter(|(w, h)| *w > 0 && *h > 0)
            .map(|(w, h)| (w as u32, h as u32));
        let (width, height) = settings.max_resolution.estimate(native);
        Ok(Estimate {
            width,
            height,
            bitrate_kbps: settings.bitrate_kbps((width, height)),
        })
    }
}

#[cfg(windows)]
impl From<mxterm_uulan_viewer::discovery::Found> for Device {
    fn from(found: mxterm_uulan_viewer::discovery::Found) -> Self {
        Self {
            host: found.addr.to_string(),
            port: found.port,
            name: found.name,
            os: match found.os {
                0 => "Mac",
                1 => "Windows",
                _ => "UULAN",
            },
            via: found.via,
            remote_via: found.mac_via,
            displays: found
                .displays
                .into_iter()
                .filter(|d| d.width > 0 && d.height > 0)
                .map(|d| Display {
                    id: d.id,
                    name: d.name,
                    width: d.width,
                    height: d.height,
                    main: d.main,
                })
                .collect(),
        }
    }
}

#[cfg(windows)]
fn valid_host(host: &str) -> bool {
    !host.is_empty()
        && !host.contains(':')
        && !host.chars().any(|c| c.is_whitespace() || c.is_control())
}

#[cfg(windows)]
fn refresh_targets<'a>(
    current_host: Option<&'a str>,
    port: u16,
    saved: &'a [(String, u16)],
) -> Vec<(&'a str, u16)> {
    let mut seen = std::collections::HashSet::new();
    current_host
        .into_iter()
        .map(|host| (host, port))
        .chain(saved.iter().map(|(host, port)| (host.as_str(), *port)))
        .filter(|&(host, port)| {
            (1..=65533).contains(&port) && valid_host(host) && seen.insert((host, port))
        })
        .collect()
}

/// A named host requests just that device's displays. Only an explicit LAN refresh broadcasts.
#[tauri::command]
pub async fn uulan_discover(
    app: tauri::AppHandle,
    host: Option<String>,
    port: u16,
    current_host: Option<String>,
) -> Result<Vec<Device>, AppError> {
    #[cfg(not(windows))]
    {
        let _ = (app, host, port, current_host);
        Err(unsupported())
    }
    #[cfg(windows)]
    discover(host, port, current_host, move || {
        crate::storage_repository::StorageRepository::open_app(&app)?.uulan_endpoints()
    })
    .await
}

#[cfg(windows)]
async fn discover(
    host: Option<String>,
    port: u16,
    current_host: Option<String>,
    load_saved: impl FnOnce() -> Result<Vec<(String, u16)>, AppError> + Send + 'static,
) -> Result<Vec<Device>, AppError> {
    let peers = if host.is_none() && (1..=65533).contains(&port) {
        tailscale::online_ipv4().await
    } else {
        Vec::new()
    };
    tauri::async_runtime::spawn_blocking(move || {
        discover_devices(host.as_deref(), port, current_host.as_deref(), || {
            let mut endpoints = load_saved()?;
            endpoints.extend(peers.into_iter().map(|ip| (ip.to_string(), port)));
            Ok(endpoints)
        })
    })
    .await
    .map_err(|e| {
        AppError::new(
            "uulan_discovery_failed",
            "无法读取 UULAN 设备信息。",
            e,
            true,
        )
    })?
}

#[cfg(windows)]
fn discover_devices(
    host: Option<&str>,
    port: u16,
    current_host: Option<&str>,
    load_saved: impl FnOnce() -> Result<Vec<(String, u16)>, AppError>,
) -> Result<Vec<Device>, AppError> {
    use mxterm_uulan_viewer::discovery;
    use std::time::Duration;

    if !(1..=65533).contains(&port) || host.is_some_and(|s| !valid_host(s)) {
        return Err(AppError::new(
            "uulan_endpoint_invalid",
            "请检查主机和端口。",
            "invalid UULAN endpoint",
            true,
        ));
    }
    let hosts = match host {
        Some(host) => discovery::probe(host, port, Duration::from_millis(700))
            .into_iter()
            .collect(),
        None => {
            let saved = load_saved()?;
            let targets = refresh_targets(current_host, port, &saved);
            discovery::discover_with_hosts(port, &targets, Duration::from_millis(1100))
        }
    };
    Ok(hosts
        .into_iter()
        .filter(|d| (1..=65533).contains(&d.port))
        .map(Device::from)
        .collect())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::connections::{UulanQuality, UulanResolution};

    #[test]
    fn refresh_includes_current_and_saved_hosts_with_their_own_ports() {
        let saved = [
            ("mac.example".into(), 47800),
            ("mac.example".into(), 49000),
            ("desktop.example".into(), 47800),
            ("".into(), 47800),
            ("invalid host".into(), 47800),
            ("invalid.example".into(), 65534),
        ];
        assert_eq!(
            refresh_targets(Some("mac.example"), 47800, &saved),
            [
                ("mac.example", 47800),
                ("mac.example", 49000),
                ("desktop.example", 47800)
            ]
        );
        assert_eq!(
            refresh_targets(Some("mac.example"), 47800, &[]),
            [("mac.example", 47800)]
        );
        assert_eq!(refresh_targets(None, 47800, &saved).len(), 3);
        assert!(refresh_targets(None, 47800, &[]).is_empty());
    }

    #[test]
    #[ignore = "Requires an online Tailscale UULAN peer at MXTERM_UULAN_TEST_HOST"]
    fn empty_refresh_finds_online_tailscale_peer_without_a_profile() {
        let target = std::env::var("MXTERM_UULAN_TEST_HOST").unwrap();
        let devices =
            tauri::async_runtime::block_on(discover(None, 47800, None, || Ok(vec![]))).unwrap();
        eprintln!(
            "Empty refresh: {} devices, {} Windows, {} Mac",
            devices.len(),
            devices.iter().filter(|d| d.os == "Windows").count(),
            devices.iter().filter(|d| d.os == "Mac").count()
        );
        assert_eq!(
            devices
                .iter()
                .filter(|d| d.host == target && d.port == 47800)
                .count(),
            1
        );
    }

    #[test]
    #[ignore = "Requires a live UULAN device at MXTERM_UULAN_TEST_HOST on the default port"]
    fn uulan_refresh_reaches_a_known_device_before_and_after_saving() {
        let target = std::env::var("MXTERM_UULAN_TEST_HOST").unwrap();
        let port = 47800;
        for saved in [false, true] {
            let current = (!saved).then_some(target.as_str());
            let devices = discover_devices(None, port, current, || {
                Ok(if saved {
                    vec![(target.clone(), port)]
                } else {
                    vec![]
                })
            })
            .unwrap();
            let matches = devices
                .iter()
                .filter(|d| d.host == target && d.port == port);
            eprintln!("saved={saved}, responding devices={}", devices.len());
            assert_eq!(matches.count(), 1);
        }
    }

    #[test]
    fn uulan_probe_reads_two_displays_without_a_control_session() {
        use std::{net::UdpSocket, thread, time::Duration};
        let socket = UdpSocket::bind(("127.0.0.1", 0)).unwrap();
        let port = socket.local_addr().unwrap().port() - 2;
        socket
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let host = thread::spawn(move || {
            let mut buf = [0; 64];
            let (n, source) = socket.recv_from(&mut buf).unwrap();
            assert_eq!(&buf[..n], &[0x53, 0x4c, 0x30, 0, 0, 0, 0, 0, 2, 0]);
            let mut reply = vec![0x53, 0x4c, 0x31, 0, 0, 0, 0, 0, 2, 0];
            reply.extend(port.to_le_bytes());
            reply.extend([3, b'M', b'a', b'c', 2]);
            for (id, w, h, main) in [(8u32, 1920u16, 1080u16, 1), (17, 2560, 1440, 0)] {
                reply.extend(id.to_le_bytes());
                reply.extend(w.to_le_bytes());
                reply.extend(h.to_le_bytes());
                reply.extend([main, 0]);
            }
            socket.send_to(&reply, source).unwrap();
        });
        let result = discover_devices(Some("127.0.0.1"), port, None, || {
            panic!("loading displays must not read saved connections")
        })
        .unwrap();
        host.join().unwrap();
        assert_eq!(result.len(), 1);
        let device = &result[0];
        assert_eq!(device.port, port);
        assert_eq!(device.os, "Mac");
        assert!(device.displays[0].main);
        assert_eq!(
            (device.displays[1].id, device.displays[1].width),
            (17, 2560)
        );
        assert!(discover_devices(None, 65535, None, || unreachable!()).is_err());
    }

    #[test]
    fn estimate_uses_negotiated_size_and_preserves_old_profiles() {
        let mut config: UulanConfig =
            serde_json::from_str(r#"{"fps":60,"h264":false,"audio":true,"chroma_444":false}"#)
                .unwrap();
        assert_eq!(config.audio, Some(true));
        assert_eq!(config.chroma_444, Some(false));
        assert!(!config.video(&preferences::Defaults::default()).chroma_444);
        config.quality = UulanQuality::Original;
        config.resolution = UulanResolution::R2160;
        let estimate = uulan_estimate(config.clone(), Some((1920, 1080))).unwrap();
        assert_eq!(
            (estimate.width, estimate.height, estimate.bitrate_kbps),
            (1920, 1080, 37324)
        );
        config.resolution = UulanResolution::R720;
        config.quality = UulanQuality::Custom;
        config.custom_mbps = 55;
        let estimate = uulan_estimate(config.clone(), Some((2560, 1600))).unwrap();
        assert_eq!(
            (estimate.width, estimate.height, estimate.bitrate_kbps),
            (1152, 720, 55000)
        );
        config.custom_mbps = 401;
        assert!(config.validate().is_err());
        config.custom_mbps = 2;
        config.h264 = true;
        config.chroma_444 = Some(true);
        assert!(config.validate().is_ok());
        assert!(config.video(&preferences::Defaults::default()).regions);
        let settings = config.video(&preferences::Defaults::default());
        assert!(settings.clipboard);
        assert!(settings.chroma_444_with(false));
        assert!(!settings.for_host(Some(1)).chroma_444_with(false));
        config.hevc = true;
        assert!(config.validate().is_err());
    }
}
