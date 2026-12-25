//! Optional address source for an explicit UULAN refresh. Only a UULAN reply
//! can put a device in the picker.
use serde::Deserialize;
use std::{collections::HashMap, net::Ipv4Addr, path::PathBuf, process::Stdio, time::Duration};
use tokio::{io::AsyncReadExt, process::Command, time::timeout};

#[derive(Deserialize)]
struct Status {
    #[serde(rename = "BackendState")]
    state: String,
    #[serde(rename = "Peer")]
    peers: Option<HashMap<String, Peer>>,
}

#[derive(Deserialize)]
struct Peer {
    #[serde(rename = "Online", default)]
    online: bool,
    #[serde(rename = "TailscaleIPs")]
    ips: Option<Vec<String>>,
}

fn parse_status(bytes: &[u8]) -> Result<Vec<Ipv4Addr>, &'static str> {
    let status: Status = serde_json::from_slice(bytes).map_err(|_| "invalid status JSON")?;
    if status.state != "Running" {
        return Ok(vec![]);
    }
    // Peer excludes Self. Never use advertised subnet routes, DNS names or relay addresses.
    Ok(status
        .peers
        .unwrap_or_default()
        .into_values()
        .filter(|peer| peer.online)
        .flat_map(|peer| peer.ips.unwrap_or_default())
        .filter_map(|ip| ip.parse::<Ipv4Addr>().ok())
        .filter(|ip| {
            !ip.is_unspecified() && !ip.is_loopback() && !ip.is_multicast() && !ip.is_broadcast()
        })
        .collect())
}

async fn read_status(path: PathBuf) -> Result<Vec<Ipv4Addr>, &'static str> {
    const MAX_BYTES: u64 = 8 * 1024 * 1024;
    let mut child = Command::new(path)
        .args(["status", "--json"])
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| "CLI start failed")?;
    let mut bytes = Vec::new();
    child
        .stdout
        .take()
        .ok_or("no stdout")?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| "status read failed")?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("status too large");
    }
    if !child.wait().await.map_err(|_| "CLI wait failed")?.success() {
        return Err("status command failed");
    }
    parse_status(&bytes)
}

pub(super) async fn online_ipv4() -> Vec<Ipv4Addr> {
    // Never resolve an executable relative to the workspace or current directory.
    let Some(path) = ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(|root| PathBuf::from(root).join("Tailscale").join("tailscale.exe"))
        .find(|path| path.is_absolute() && path.is_file())
    else {
        return vec![];
    };
    let result = timeout(Duration::from_millis(1000), read_status(path)).await;
    let reason = match result {
        Ok(Ok(ips)) => return ips,
        Ok(Err(reason)) => reason,
        Err(_) => "status timeout",
    };
    // The CLI can include private peer metadata in both output streams.
    eprintln!("[uulan] Tailscale unavailable ({reason}), continuing with LAN and known hosts");
    vec![]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_online_peer_ipv4_addresses_are_candidates() {
        let status = br#"{
            "BackendState":"Running",
            "Self":{"Online":true,"TailscaleIPs":["192.0.2.1"]},
            "Peer":{
                "one":{"Online":true,"TailscaleIPs":["192.0.2.2","fd00::1","bad","127.0.0.1","255.255.255.255"],
                       "AllowedIPs":["192.0.2.0/24"],"HostName":"ignored.example"},
                "two":{"Online":false,"TailscaleIPs":["192.0.2.3"]},
                "three":{"Online":true,"TailscaleIPs":null},
                "four":{"TailscaleIPs":["192.0.2.4"]}
            }
        }"#;
        assert_eq!(parse_status(status).unwrap(), [Ipv4Addr::new(192, 0, 2, 2)]);
    }

    #[test]
    fn stopped_empty_or_malformed_status_cannot_add_targets() {
        assert!(parse_status(br#"{"BackendState":"Stopped","Peer":{"one":{"Online":true,"TailscaleIPs":["192.0.2.2"]}}}"#).unwrap().is_empty());
        assert!(parse_status(br#"{"BackendState":"Running","Peer":null}"#)
            .unwrap()
            .is_empty());
        assert!(parse_status(b"malformed").is_err());
    }
}
