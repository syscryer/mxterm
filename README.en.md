# mXterm

[简体中文](README.md) · English

[![Release](https://img.shields.io/github/v/release/syscryer/mxterm?label=release)](https://github.com/syscryer/mxterm/releases)
[![GitHub Release](https://img.shields.io/github/actions/workflow/status/syscryer/mxterm/release.yml?label=release)](https://github.com/syscryer/mxterm/actions/workflows/release.yml)

mXterm is a local-first desktop workspace for developers and system administrators on Windows, macOS, and Linux. Open a local shell, connect to a remote desktop, transfer files, and monitor servers in the same application.

The interface uses React. Rust and Tauri v2 handle connection protocols, local storage, and operating system integration. The desktop app runs without a local Node.js or Express server.

To change the language, open **Settings → General → Interface language** (设置 → 基础设置 → 界面语言). Choose **English**, **简体中文**, or **Follow system**. Changes take effect immediately. Follow system selects Simplified Chinese for Chinese locales and English for other locales.

## Features

- **Connections** — Organize SSH, RDP, UULAN, VNC, Telnet, and serial connections into groups. Search, duplicate, or launch saved profiles and revisit favorites and recent connections.
- **Terminals** — Run local shells, SSH, Telnet, and serial sessions in tabs. Split the workspace horizontally, vertically, or into four panes. Customize xterm.js settings and reconnect after a disconnect.
- **Remote desktops** — Connect over RDP, UULAN or VNC. For VNC, choose embedded noVNC, a separate runner window, or an external viewer.
- **UULAN on Windows** — Enable remote control on the host, then create a UULAN connection with its address, port (default 47800) and a dedicated password. Multiple sessions share the native RDP tab window. The UULAN toolbar offers display switching, game mode, privacy controls and file transfers. Paste text, images and files into the focused session or copy them back from the host. Press `Ctrl + Alt + Enter` to toggle full screen. **Passwords, video, audio, input, clipboard contents and files travel unencrypted. Use only on a trusted network.**
- **Temporary Windows host** — Choose Settings → Remote desktop → Host. Start with a temporary password, optionally enable HTTPS browser access, and disconnect the current viewer or stop hosting. Hosting ends when you quit the app. Both hosting and browser access work without a separate UULAN installation.
- **SFTP** — Browse directories, drag files to upload them, download files, and rename or delete remote items.
- **Transfer queue** — Track progress, speed, and status. Cancel transfers, retry failures, and clear completed entries.
- **Remote editing** — Edit text files in Monaco with find and replace, unsaved-change prompts, and conflict checks before saving.
- **Server tools** — Monitor hosts, manage SSH tunnels, inspect Docker containers, images, and logs, run network diagnostics, and manage scheduled tasks. A command library and file tools support recurring work.
- **AI and MCP** — The terminal assistant can use terminal output, connection details, draft commands, and recent commands to suggest actions and flag risky commands. MCP tools can access connection information and perform SSH operations within the permissions you grant.
- **Migration and sync** — Import and export connections, groups, accounts, and saved credentials with password-based encryption. Manually sync connections, accounts, tunnels, and security snapshots over WebDAV.
- **Settings** — Adjust interface density, window materials, accent colors, fonts, keyboard shortcuts, local shells, AI, MCP, and sync preferences.
- **Updates** — Check for updates in the app on supported installations. The Tauri updater reads release metadata from GitHub Releases.

## Downloads

Get the [latest release](https://github.com/syscryer/mxterm/releases/latest) or browse [all releases](https://github.com/syscryer/mxterm/releases). GitHub Releases is the only official distribution channel.

| Platform | Downloads | In-app updates |
|---|---|---|
| Windows x64 | NSIS installer, portable ZIP | NSIS installations only |
| macOS on Apple silicon | DMG, app archive | Yes |
| Linux x64 | AppImage, DEB, RPM | AppImage only |

Intel Macs are currently unsupported. Update the Windows portable ZIP and Linux DEB or RPM packages manually. These downloads are excluded from `latest.json`.

## Development

Windows is the recommended environment for development and testing. Install Node.js, pnpm, Rust, and the Tauri system dependencies for your platform. For Windows builds, install the browser target first with `rustup target add wasm32-unknown-unknown`. From the repository root, run

```powershell
pnpm install
pnpm tauri:dev
```

Run the project checks and release tests with

```powershell
pnpm check
pnpm test:release
```

Choose the packaging command for your host. The `package:all` command builds packages for the current platform.

```powershell
pnpm package:win
pnpm package:mac-arm64
pnpm package:linux
pnpm package:all
```

## Releases

Pushing a `v*` tag triggers the [Release workflow](.github/workflows/release.yml) for `syscryer/mxterm`. A manual run builds all platforms, assembles the assets, and validates `latest.json` and the checksums without publishing a release.

Before tagging, check that the version matches in `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`. Configure these GitHub Actions secrets for the Tauri updater.

- `TAURI_SIGNING_PRIVATE_KEY` holds the required private signing key.
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` holds the password if the key is password-protected.

Replace `X.Y.Z` with the release version and use the repository's `github` remote.

```powershell
git status --short
git tag vX.Y.Z
git push github vX.Y.Z
```

The workflow builds Windows x64, macOS on Apple silicon, and Linux x64 packages. It also generates ZIP and tar.gz source archives, `latest.json`, and `SHA256SUMS.txt`. Windows code signing, macOS Developer ID signing, and Apple notarization are currently unavailable.

### Diagnose AppImage startup

Open **Actions → AppImage diagnostics → Run workflow** and enter a published tag such as `v0.1.25`. The [diagnostic workflow](.github/workflows/appimage-diagnostics.yml) checks the release checksum, then tests startup with and without a system tray on a virtual Ubuntu 22.04 display. Ubuntu's Firejail package disables networking for the app and makes its working directory read-only. The workflow leaves releases unchanged.

Download the `appimage-diagnostics` artifact to inspect window dimensions, timing, exit status, and diagnostic messages. When `stopped_by=probe`, the test stopped the process. That exit status alone does not indicate an application crash.

## Project documentation

The following documents are in Chinese.

- [X11 forwarding guide](docs/usage/x11-forwarding.md)
- [Product requirements](docs/requirements/m-xterm-requirements.md)
- [Open source projects with permissive licenses](docs/research/permissive-open-source-references.md)
- [MVP foundation and SSH investigation plan](docs/plans/2026-06-05-mxterm-mvp-foundation-and-ssh-spike.md)
- [Storage, security, and sync plan](docs/plans/2026-06-20-storage-security-sync-foundation.md)
- [Development guidelines](docs/spec/)

## License

mXterm is available under the [MIT License](LICENSE).

## Acknowledgments

Thanks to the [LINUX DO](https://linux.do/) community for its support and feedback.
