# mXterm

简体中文 · [English](README.en.md)

[![Release](https://img.shields.io/github/v/release/syscryer/mxterm?label=release)](https://github.com/syscryer/mxterm/releases)
[![GitHub Release](https://img.shields.io/github/actions/workflow/status/syscryer/mxterm/release.yml?label=release)](https://github.com/syscryer/mxterm/actions/workflows/release.yml)

mXterm 是一个基于 Tauri v2、React 和 Rust 的本地优先、跨平台终端与远程运维工作区，面向需要同时管理本地 Shell、SSH、RDP、UULAN、VNC、Telnet、串口和服务器工具的开发者与运维人员。

项目把终端、远程桌面、SFTP 文件管理、Docker、端口隧道、主机监控、远程任务、AI 助手和 MCP 能力整合在一个轻量桌面应用中。运行时不依赖 Node/Express 本地服务；前端负责桌面交互，连接协议、本地存储和跨平台能力由 Rust/Tauri 承载。

在 **设置 → 基础设置 → 界面语言** 中可选择跟随系统、简体中文或 English，切换后立即生效。跟随系统时，中文环境显示简体中文，其他环境显示英文。

## 功能概览

- 连接管理：统一管理 SSH、RDP、UULAN、VNC、Telnet 和串口连接，支持分组、最近连接、收藏、搜索、复制配置和快速启动。
- 终端工作区：支持 SSH、本地 Shell、Telnet 和串口字符会话，以及多标签、横向/纵向/四分屏、xterm.js 渲染、终端配置和断线重连。
- 远程桌面支持 RDP、UULAN 与 VNC。VNC 可使用内嵌 noVNC、独立 runner 窗口或外部 viewer。
- Windows 端可在「新增连接」中选择 UULAN，填写已开启允许被控的设备地址、端口（默认 47800）和专用密码。多个连接与原生 RDP 共用一个多标签窗口。UULAN 工具栏支持切换显示器、游戏模式、隐私屏和文件传输。前台粘贴可发送文本、图片和文件，远端复制可回传本机。按 `Ctrl + Alt + Enter` 切换全屏。**密码、画面、声音、输入、剪贴板和文件均未加密，仅限可信网络。** [控制端说明](src-tauri/uulan-viewer/README.md)
- Windows「设置 → 远程桌面 → 本机被控」支持临时密码、查看与断开连接、可选的 HTTPS 网页控制。默认关闭，退出应用即停止。临时被控和网页控制均由 mXterm 提供，无需另装 UULAN。[被控端说明](src-tauri/uulan-host/README.md)
- SFTP 文件：远程目录浏览、上传下载、拖拽上传、重命名、删除和目录操作。
- 传输队列：上传下载进度、速度、状态、取消、失败重试和完成清理。
- 远程编辑：面向文本文件的 Monaco 编辑器、未保存提示、保存冲突检查和查找替换。
- 运维工具：主机监控、SSH 端口隧道、Docker 容器/镜像/日志管理、网络诊断、远端定时任务、命令库、文件工具和传输状态入口。
- AI 与 MCP：AI 终端助手可结合终端输出、连接信息、命令草稿和最近命令生成建议并提示高风险命令；MCP 可按授权范围向 Agent 工具提供连接信息和 SSH 操作。
- 数据迁移与同步：支持用密码加密导入导出连接、分组、账号和已保存凭据，并可通过 WebDAV 手动同步连接、账号、隧道和安全快照。
- 应用设置：外观密度、窗口材质、强调色、字体、快捷键、本地终端、AI、MCP 和同步配置。
- 自动更新：GitHub Release 上的 Tauri updater metadata，桌面安装版可在应用内检查更新。

## 下载

正式发布只走 GitHub Release：

- [GitHub Releases](https://github.com/syscryer/mxterm/releases)
- [最新版本](https://github.com/syscryer/mxterm/releases/latest)

当前发布主线：

| 平台 | 产物 | 应用内更新 |
|---|---|---|
| Windows x64 | NSIS 安装包、绿色版 zip | 仅 NSIS 安装版 |
| macOS Apple Silicon | Apple Silicon 安装/下载资产 | 支持 |
| Linux x64 | AppImage、deb、rpm | 仅 AppImage |

首版不发布 macOS Intel。Windows 绿色版和 Linux deb/rpm 作为手动下载资产保留，不写入 `latest.json` 自动更新目标。

## 开发

推荐在 Windows 上开发和验证。需要提前安装 Node.js、pnpm、Rust 和 Tauri 所需系统依赖。Windows 首次构建前运行 `rustup target add wasm32-unknown-unknown`，用于编译内嵌网页控制端。

```powershell
pnpm install
pnpm tauri:dev
```

常用检查命令：

```powershell
pnpm check
pnpm test:release
```

平台打包入口：

```powershell
pnpm package:win
pnpm package:mac-arm64
pnpm package:linux
pnpm package:all
```

## 发布流程

本仓库只配置 GitHub Release 发布渠道，目标仓库为 `syscryer/mxterm`。正式发布由 `v*` tag 触发，`workflow_dispatch` 手动触发只做完整构建、资产整理、`latest.json` 和校验文件验证，不创建 GitHub Release。

发布前需要保证三个版本号一致：

- `package.json`
- `src-tauri/Cargo.toml`
- `src-tauri/tauri.conf.json`

GitHub Secrets：

- `TAURI_SIGNING_PRIVATE_KEY`：必填，Tauri updater 私钥内容。
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`：可选，私钥密码。

发布步骤：

```powershell
git status --short
git tag vX.Y.Z
git push github vX.Y.Z
```

Release workflow 会构建 Windows x64、macOS Apple Silicon 和 Linux x64，并生成平台安装包、源码 zip、源码 tar.gz、`latest.json` 和 `SHA256SUMS.txt`。Windows 代码签名、macOS Developer ID 签名和 notarization 暂未接入，workflow 中保留后续扩展入口。

### 排查 AppImage 启动问题

在 GitHub 的 **Actions → AppImage diagnostics → Run workflow** 中填写已发布的标签（如 `v0.1.25`）。[诊断工作流](.github/workflows/appimage-diagnostics.yml) 会校验发布包的 SHA-256，再在 Ubuntu 22.04 的虚拟显示器上分别测试无托盘和有托盘两种环境。它使用 Ubuntu 自带的 Firejail，禁用应用网络并将工作目录设为只读，不会创建或修改发布版本。

下载 `appimage-diagnostics` 工件查看窗口尺寸、耗时、退出状态和错误摘要。如果 `stopped_by=probe`，表示测试主动停止了进程，此时的退出码不能用来判断应用是否崩溃。

## 项目文档

- [X11 Forwarding 使用说明](docs/usage/x11-forwarding.md)
- [需求文档](docs/requirements/m-xterm-requirements.md)
- [宽松协议开源项目参考](docs/research/permissive-open-source-references.md)
- [MVP 工程基座与 SSH Spike 计划](docs/plans/2026-06-05-mxterm-mvp-foundation-and-ssh-spike.md)
- [Storage / Security / Sync Foundation 计划](docs/plans/2026-06-20-storage-security-sync-foundation.md)
- [开发规范](docs/spec/)

## 许可

本项目采用 [MIT License](LICENSE) 开源。

## 致谢

感谢 [LINUX DO](https://linux.do/) 社区的支持与反馈。
