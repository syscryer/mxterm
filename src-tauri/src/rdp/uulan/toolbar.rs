//! Native UULAN controls share the host's tab geometry, theme and popup menu.
use super::*;
use mxterm_uulan_viewer::session_ui::{Action, Cmd, Entry, Icon, MenuKind, Tool};
use windows::Win32::{
    Foundation::{COLORREF, POINT, RECT},
    Graphics::Gdi::*,
};

pub(super) const CANCEL: u32 = WM_APP + 52;
pub(in crate::rdp) const OPEN: u32 = WM_APP + 51;
const TOOLS: [Tool; 7] = [
    Tool::Quality,
    Tool::Keys,
    Tool::Files,
    Tool::Audio,
    Tool::Stats,
    Tool::Fullscreen,
    Tool::More,
];

fn active(state: &ActiveXHostWindowState) -> Option<(&ActiveXHostSession, &Surface)> {
    let session = state.sessions.get(state.active_index)?;
    let DesktopClient::Uulan(surface) = &session.client else {
        return None;
    };
    session
        .connection
        .display_ready()
        .then_some((session, surface))
}

fn buttons(width: i32, dpi: u32) -> impl Iterator<Item = (Tool, RECT)> {
    let dip = move |n| scale_dip_value(n, dpi);
    let count = if width >= dip(920) { TOOLS.len() } else { 1 };
    let right = tab_menu::latency_rect(width, dpi).left - dip(4);
    let step = dip(50);
    TOOLS
        .into_iter()
        .rev()
        .take(count)
        .enumerate()
        .map(move |(i, tool)| {
            let x = right - i as i32 * step;
            (tool, rect_from_points(x - step, dip(4), x, dip(32)))
        })
}

pub(in crate::rdp) fn reserved(state: &ActiveXHostWindowState, width: i32, dpi: u32) -> i32 {
    if active(state).is_none() {
        return 0;
    }
    reserved_width(width, dpi)
}

fn reserved_width(width: i32, dpi: u32) -> i32 {
    buttons(width, dpi).count() as i32 * scale_dip_value(50, dpi) + scale_dip_value(24, dpi)
}

pub(in crate::rdp) fn hit(
    state: &ActiveXHostWindowState,
    width: i32,
    dpi: u32,
    p: (i32, i32),
) -> Option<Tool> {
    active(state)?;
    buttons(width, dpi)
        .find(|(_, r)| point_in_rect(p, r))
        .map(|(tool, _)| tool)
}

pub(in crate::rdp) fn paint(
    dc: HDC,
    state: &ActiveXHostWindowState,
    width: i32,
    dpi: u32,
    colors: &NativeRdpAppearance,
) {
    let Some((_, surface)) = active(state) else {
        return;
    };
    let v = surface.viewer.borrow();
    draw(
        dc,
        width,
        dpi,
        colors,
        v.audio_on(),
        v.options().video.show_stats,
        state.chrome_hot_button,
        state.chrome_pressed_button,
    );
}

fn draw(
    dc: HDC,
    width: i32,
    dpi: u32,
    colors: &NativeRdpAppearance,
    audio: bool,
    stats: bool,
    hot: Option<RdpHostChromeButton>,
    pressed: Option<RdpHostChromeButton>,
) {
    for (tool, mut r) in buttons(width, dpi) {
        let button = RdpHostChromeButton::Uulan(tool);
        let (label, on) = match tool {
            Tool::Quality => ("画质", false),
            Tool::Keys => ("按键", false),
            Tool::Audio => (if audio { "声音" } else { "静音" }, audio),
            Tool::Stats => ("统计", stats),
            Tool::Fullscreen => ("全屏", false),
            Tool::More => ("更多", false),
            Tool::Files => ("文件", false),
        };
        draw_native_host_button(
            dc,
            button,
            r,
            hot == Some(button) || on,
            pressed == Some(button),
            colors,
            false,
            dpi,
        );
        unsafe {
            let old = SetTextColor(dc, COLORREF(colors.text));
            let mut text: Vec<_> = label.encode_utf16().collect();
            DrawTextW(
                dc,
                &mut text,
                &mut r,
                DT_SINGLELINE | DT_VCENTER | DT_CENTER | DT_NOPREFIX,
            );
            SetTextColor(dc, old);
            if on {
                let x = (r.left + r.right) / 2;
                let y = r.bottom - scale_dip_value(5, dpi);
                let d = scale_dip_value(7, dpi);
                fill(
                    dc,
                    rect_from_points(x - d, y, x + d, y + scale_dip_value(2, dpi)),
                    colors.primary,
                );
            }
        }
    }
}

unsafe fn fill(dc: HDC, r: RECT, color: u32) {
    let brush = CreateSolidBrush(COLORREF(color));
    FillRect(dc, &r, brush);
    let _ = DeleteObject(brush.into());
}

fn item(label: &str, cmd: Cmd, checked: bool) -> Entry {
    Entry::Item {
        label: label.into(),
        cmd: Some(cmd),
        checked,
        enabled: true,
        keys: None,
        icon: None,
    }
}

fn menu_entries(v: &Viewer, tool: Tool, full: bool) -> Vec<Entry> {
    let s = &v.options().video;
    match tool {
        Tool::Quality => v.menu(MenuKind::Quality),
        Tool::Keys => v.menu(MenuKind::Keys),
        Tool::Files => v.menu(MenuKind::Files),
        Tool::More => {
            let mut rows = vec![];
            for (label, kind) in [
                ("画质", MenuKind::Quality),
                ("按键", MenuKind::Keys),
                ("文件", MenuKind::Files),
            ] {
                rows.push(Entry::Sub {
                    label: label.into(),
                    items: v.menu(kind),
                    icon: None,
                });
            }
            rows.push(item(
                if s.audio && !v.audio_on() {
                    "声音（对端未启用）"
                } else {
                    "声音"
                },
                Cmd::Audio,
                v.audio_on(),
            ));
            rows.push(item(v.clipboard_label(), Cmd::Clipboard, v.clipboard_on()));
            let mut display = Vec::new();
            let mut info = Vec::new();
            for entry in v.menu(MenuKind::Full) {
                match entry {
                    Entry::Item {
                        cmd: Some(Cmd::Privacy | Cmd::DisplayOff),
                        ..
                    }
                    | Entry::Sub {
                        icon: Some(Icon::Resolution | Icon::PrivacyImage),
                        ..
                    } => display.push(entry),
                    Entry::Item {
                        cmd: Some(Cmd::Game),
                        ..
                    } => rows.push(item("游戏模式    Ctrl+Alt+Shift+G", Cmd::Game, v.game())),
                    Entry::Sub {
                        icon: Some(Icon::More),
                        items,
                        ..
                    } => {
                        info = items
                            .into_iter()
                            .filter(|e| matches!(e, Entry::Item { cmd: None, .. }))
                            .collect::<Vec<_>>();
                    }
                    _ => {}
                }
            }
            if !display.is_empty() {
                rows.push(Entry::Sub {
                    label: "屏幕与隐私".into(),
                    icon: None,
                    items: display,
                });
            }
            info.push(item(
                "全屏悬浮按钮    Ctrl+Alt+Shift+T",
                Cmd::Toolbar,
                s.show_toolbar,
            ));
            info.push(item("刷新画面", Cmd::Refresh, false));
            rows.push(Entry::Sub {
                label: "连接信息与选项".into(),
                icon: None,
                items: info,
            });
            rows.push(item(
                "显示统计    Ctrl+Alt+Shift+S",
                Cmd::Stats,
                s.show_stats,
            ));
            rows.push(item(
                if full {
                    "退出全屏    Ctrl+Alt+Enter"
                } else {
                    "全屏    Ctrl+Alt+Enter"
                },
                Cmd::Fullscreen,
                false,
            ));
            rows.push(item("最小化", Cmd::Minimize, false));
            rows.push(item("断开连接", Cmd::Disconnect, false));
            rows
        }
        _ => vec![],
    }
}

const DIRECTORY: &str = "receive-directory";
fn menu_rows(v: &Viewer, tool: Tool, full: bool) -> Vec<tab_menu::Row> {
    let mut menu = rows(menu_entries(v, tool, full));
    let files = if tool == Tool::Files {
        Some(&mut menu)
    } else {
        menu.iter_mut()
            .find(|row| row.entry.label == "文件")
            .map(|row| &mut row.children)
    };
    if let Some(files) = files {
        if !v.can_browse() {
            files.retain(|row| row.entry.id.as_deref() != Some(&Cmd::BrowseFiles.id().to_string()));
        }
        files.push(tab_menu::Row {
            entry: tab_menu::Entry {
                id: Some(DIRECTORY.into()),
                label: "更改接收目录…".into(),
                open: false,
                icon: None,
            },
            children: vec![],
            checked: false,
        });
    }
    menu
}

fn rows(entries: Vec<Entry>) -> Vec<tab_menu::Row> {
    entries
        .into_iter()
        .filter_map(|e| {
            let (label, id, children, checked) = match e {
                Entry::Item {
                    mut label,
                    cmd,
                    checked,
                    enabled,
                    keys,
                    ..
                } => {
                    if matches!(
                        cmd,
                        Some(Cmd::Quality(mxterm_uulan_viewer::config::Quality::Custom))
                    ) {
                        label = label.split('，').next()?.to_owned() + "）";
                    }
                    if let Some(keys) = keys {
                        label.push_str("    ");
                        label.push_str(&keys);
                    }
                    (
                        label,
                        cmd.filter(|_| enabled).map(|c| c.id().to_string()),
                        vec![],
                        checked,
                    )
                }
                Entry::Sub { label, items, .. } => (label, Some(String::new()), rows(items), false),
                Entry::Separator => return None,
            };
            Some(tab_menu::Row {
                entry: tab_menu::Entry {
                    label,
                    id,
                    open: false,
                    icon: None,
                },
                children,
                checked,
            })
        })
        .collect()
}

pub(in crate::rdp) fn post(hwnd: HWND, child: HWND, tool: Tool) {
    if let Some(index) = TOOLS.iter().position(|t| *t == tool) {
        unsafe {
            let _ = PostMessageW(Some(hwnd), OPEN, WPARAM(index), LPARAM(child.0 as isize));
        }
    }
}

// A delayed startup request must never toggle an already full-screen tab back.
const START_FULLSCREEN: usize = usize::MAX;
pub(super) fn post_start_fullscreen(hwnd: HWND, child: HWND) {
    if unsafe {
        PostMessageW(
            Some(hwnd),
            OPEN,
            WPARAM(START_FULLSCREEN),
            LPARAM(child.0 as isize),
        )
    }
    .is_err()
    {
        notice(child, "无法自动进入全屏，请按 Ctrl + Alt + Enter");
    }
}

pub(super) fn post_action(hwnd: HWND, child: HWND, action: Action) {
    match action {
        Action::OpenMenu => post(hwnd, child, Tool::More),
        Action::Cmd(cmd) => unsafe {
            let _ = PostMessageW(
                Some(hwnd),
                OPEN,
                WPARAM(cmd.id() as usize),
                LPARAM(child.0 as isize),
            );
        },
    }
}

pub(in crate::rdp) unsafe fn open(hwnd: HWND, w: WPARAM, l: LPARAM) {
    if w.0 == START_FULLSCREEN && (fullscreen(hwnd) || IsIconic(hwnd).as_bool()) {
        return;
    }
    let tool = if w.0 == START_FULLSCREEN {
        Some(Tool::Fullscreen)
    } else {
        TOOLS.get(w.0).copied()
    };
    let direct = tool
        .and_then(Tool::cmd)
        .or_else(|| Cmd::from_id(w.0 as u32).filter(|cmd| cmd.hotkey().is_some()));
    let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut ActiveXHostWindowState;
    let Some(state) = ptr.as_mut() else { return };
    let Some((s, surface)) = active(state) else {
        return;
    };
    if s.control_hwnd.0 as isize != l.0
        || state.menu.is_some()
        || state.menu_load.is_some()
        || GetForegroundWindow() != hwnd
    {
        return;
    }
    let session = s.session_id.clone();
    let viewer = surface.viewer.clone();
    let _ = KillTimer(Some(s.control_hwnd), PASTE_TIMER);
    viewer.borrow().release();
    game::unlock(s.control_hwnd);
    viewer.borrow_mut().blur_clipboard();
    let mut directory = false;
    let command = if let Some(cmd) = direct {
        Some(cmd)
    } else {
        let Some(tool) = tool else { return };
        let dpi = window_dpi_for_window(hwnd);
        let Some((width, _)) = client_size_for_window(hwnd) else {
            return;
        };
        let full = fullscreen(hwnd);
        let anchor = if full {
            edge_rect(width, dpi)
        } else {
            buttons(width, dpi)
                .find(|(t, _)| *t == tool)
                .map(|(_, r)| r)
                .unwrap_or_default()
        };
        let items = menu_rows(&viewer.borrow(), tool, full);
        let menu = match tab_menu::Menu::tree(items, s.feedback.colors().clone(), dpi) {
            Ok(m) => m,
            Err(e) => {
                eprintln!("[uulan] menu: {e}");
                return;
            }
        };
        let handle = menu.handle;
        let width_dip = menu.width_dip();
        state.menu = Some(menu);
        state.chrome_pressed_button = Some(RdpHostChromeButton::Uulan(tool));
        invalidate_activex_host_window(hwnd);
        // The native popup pumps messages, including tab changes and disconnects.
        let selected = tab_menu::track(hwnd, handle, anchor, width_dip);
        if GetWindowLongPtrW(hwnd, GWLP_USERDATA) != ptr as isize {
            return;
        }
        let state = &mut *ptr;
        clear_native_host_hover_state(state);
        clear_native_host_press_state(state);
        invalidate_activex_host_window(hwnd);
        state
            .menu
            .take()
            .and_then(|m| {
                let id = m.selection(selected)?;
                directory = id == DIRECTORY;
                id.parse().ok()
            })
            .and_then(Cmd::from_id)
    };
    let state = &mut *ptr;
    let Some((s, current)) = active(state) else {
        return;
    };
    if s.session_id != session
        || !Rc::ptr_eq(&viewer, &current.viewer)
        || GetForegroundWindow() != hwnd
    {
        return;
    }
    let child = s.control_hwnd;
    tab_surface::focus(hwnd, child);
    if directory
        || matches!(
            command,
            Some(Cmd::SendFiles | Cmd::SendFolder | Cmd::PickPrivacyImage)
        )
    {
        // Shell dialogs pump the native message loop. The old tab may no longer exist.
        let paths = mxterm_uulan_viewer::choose(hwnd.0 as isize, command);
        if paths.is_empty() || GetWindowLongPtrW(hwnd, GWLP_USERDATA) != ptr as isize {
            return;
        }
        let Some((now, current)) = active(&*ptr) else {
            return;
        };
        if now.session_id != session || !Rc::ptr_eq(&viewer, &current.viewer) {
            return;
        }
        tab_surface::focus(hwnd, child);
        if directory {
            match mxterm_uulan_viewer::set_directory(paths[0].clone()) {
                Ok(()) => notice(child, format!("接收目录已改为 {}", paths[0].display())),
                Err(e) => notice(child, e),
            }
        } else if command == Some(Cmd::PickPrivacyImage) {
            match viewer.borrow().privacy_picture(Some(&paths[0])) {
                Ok(()) => notice(child, "已设置隐私屏图片"),
                Err(e) => notice(child, e),
            }
        } else {
            viewer.borrow_mut().send_paths(paths);
        }
        return;
    }
    match command {
        Some(Cmd::ClearPrivacyImage) => match viewer.borrow().privacy_picture(None) {
            Ok(()) => notice(child, "隐私屏已恢复为黑屏"),
            Err(e) => notice(child, e),
        },
        Some(Cmd::Game) => {
            viewer.borrow_mut().command(Cmd::Game);
            notice(
                child,
                if viewer.borrow().game() {
                    "游戏模式已开启，按 Ctrl+Alt+Shift+G 退出"
                } else {
                    "已退出游戏模式"
                },
            );
        }
        Some(Cmd::Fullscreen) => {
            if fullscreen(hwnd) || enter_fullscreen(hwnd).is_err() {
                restore(hwnd)
            }
        }
        Some(Cmd::Minimize) => {
            let _ = ShowWindow(hwnd, SW_MINIMIZE);
        }
        Some(Cmd::Disconnect) => {
            close_activex_host_session(hwnd, state, &session, true);
            return;
        }
        Some(cmd) => viewer.borrow_mut().command(cmd),
        None => return,
    }
    invalidate_activex_host_window(hwnd);
}

use std::time::Instant;

thread_local! {
    static NOTICES: RefCell<std::collections::HashMap<isize, (Instant, String)>> = RefCell::new(Default::default());
}
pub(super) fn notice(child: HWND, text: impl Into<String>) {
    NOTICES.with(|n| {
        n.borrow_mut()
            .insert(child.0 as isize, (Instant::now(), text.into()))
    });
}
pub(super) fn forget(child: HWND) {
    NOTICES.with(|n| n.borrow_mut().remove(&(child.0 as isize)));
}

#[derive(Default)]
pub(super) struct Overlays {
    edge: RefCell<Overlay>,
    stats: RefCell<Overlay>,
    detail: RefCell<Overlay>,
    transfers: [RefCell<Overlay>; 2],
}

#[derive(Default)]
struct Overlay {
    handle: Option<HWND>,
    rect: RECT,
    text: String,
    colors: Option<Rc<RefCell<NativeRdpAppearance>>>,
}

fn edge_rect(width: i32, dpi: u32) -> RECT {
    let half = scale_dip_value(62, dpi);
    rect_from_points(
        width / 2 - half,
        0,
        width / 2 + half,
        scale_dip_value(32, dpi),
    )
}

impl Overlays {
    pub(super) fn update(
        &self,
        host: HWND,
        child: HWND,
        viewer: &RefCell<Viewer>,
        colors: &NativeRdpAppearance,
        ready: bool,
        menu: bool,
    ) {
        let Some((width, height)) = client_size_for_window(child) else {
            return;
        };
        let dpi = window_dpi_for_window(host);
        let dip = |n| scale_dip_value(n, dpi);
        let edge = edge_rect(width, dpi);
        let mut p = POINT::default();
        let mut button = self.edge.borrow_mut();
        let reveal = ready
            && fullscreen(host)
            && !viewer.borrow().game()
            && viewer.borrow().options().video.show_toolbar
            && unsafe {
                GetForegroundWindow() == host
                    && GetCursorPos(&mut p).is_ok()
                    && ScreenToClient(child, &mut p).as_bool()
                    && point_in_rect((p.x, p.y), &edge)
                    && (p.y <= dip(6) || button.shown() || menu)
            };
        button.update(child, colors, 1, edge, reveal.then_some("UULAN  工具栏  ▾"));
        let mut stats = self.stats.borrow_mut();
        let enabled = ready && viewer.borrow().options().video.show_stats;
        let message = NOTICES.with(|n| {
            n.borrow()
                .get(&(child.0 as isize))
                .filter(|(at, _)| at.elapsed() < Duration::from_secs(3))
                .map(|(_, msg)| msg.clone())
        });
        let mut detail = self.detail.borrow_mut();
        let (line, extra) = if !ready {
            (None, None)
        } else if message.is_some() {
            (message, None)
        } else if enabled {
            if let Some(text) = viewer.borrow_mut().stats_line() {
                let mut lines = text.lines();
                (
                    lines.next().map(str::to_owned),
                    lines.next().map(str::to_owned),
                )
            } else if stats.shown() && detail.shown() {
                (Some(stats.text.clone()), Some(detail.text.clone()))
            } else {
                (Some("正在采集统计…".into()), None)
            }
        } else {
            (None, None)
        };
        let y = if reveal { edge.bottom + dip(4) } else { dip(8) };
        let r = rect_from_points(dip(8), y, dip(462).min(width - dip(8)), y + dip(28));
        stats.update(child, colors, 0, r, line.as_deref());
        detail.update(
            child,
            colors,
            0,
            rect_from_points(r.left, r.bottom, r.right, r.bottom + dip(28)),
            extra.as_deref(),
        );
        let active = if ready {
            viewer.borrow().transfer_rows()
        } else {
            vec![]
        };
        let mut bottom = height - dip(10);
        for (index, overlay) in self.transfers.iter().enumerate() {
            let text = active
                .iter()
                .find(|(send, _)| *send == (index == 0))
                .map(|(_, line)| line.as_str());
            let left = ((width - dip(620)) / 2).max(dip(8));
            overlay.borrow_mut().update(
                child,
                colors,
                2 + index,
                rect_from_points(left, bottom - dip(34), width - left, bottom),
                text,
            );
            if text.is_some() {
                bottom -= dip(38)
            }
        }
    }
}

impl Overlay {
    fn shown(&self) -> bool {
        self.handle.is_some() && !self.text.is_empty()
    }
    fn update(
        &mut self,
        parent: HWND,
        colors: &NativeRdpAppearance,
        edge: usize,
        r: RECT,
        text: Option<&str>,
    ) {
        unsafe {
            let Some(text) = text else {
                if self.shown() {
                    self.text.clear();
                    let _ = ShowWindow(self.handle.unwrap(), SW_HIDE);
                }
                return;
            };
            let palette = self
                .colors
                .get_or_insert_with(|| Rc::new(RefCell::new(colors.clone())))
                .clone();
            let changed = *palette.borrow() != *colors;
            if changed {
                palette.replace(colors.clone());
            }
            if !changed && self.shown() && self.rect == r && self.text == text {
                return;
            }
            let hwnd = match self.handle {
                Some(h) => h,
                None => {
                    let Ok(h) = CreateWindowExW(
                        WS_EX_NOACTIVATE,
                        windows::core::w!("STATIC"),
                        None,
                        WS_CHILD | WS_CLIPSIBLINGS | WINDOW_STYLE(0x100),
                        0,
                        0,
                        0,
                        0,
                        Some(parent),
                        None,
                        None,
                        None,
                    ) else {
                        eprintln!("[uulan] overlay creation failed");
                        return;
                    };
                    let data = Rc::into_raw(palette);
                    if !SetWindowSubclass(h, Some(overlay_proc), edge, data as usize).as_bool() {
                        drop(Rc::from_raw(data));
                        let _ = DestroyWindow(h);
                        eprintln!("[uulan] overlay initialization failed");
                        return;
                    }
                    self.handle = Some(h);
                    h
                }
            };
            let _ = SetWindowTextW(hwnd, windows::core::PCWSTR(to_wide_null(text).as_ptr()));
            self.text = text.to_owned();
            self.rect = r;
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOP),
                r.left,
                r.top,
                r.right - r.left,
                r.bottom - r.top,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
            let _ = InvalidateRect(Some(hwnd), None, false);
        }
    }
}

// All overlays belong to the video child, so tab changes hide them synchronously.
unsafe extern "system" fn overlay_proc(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
    edge: usize,
    data: usize,
) -> LRESULT {
    let ptr = data as *const RefCell<NativeRdpAppearance>;
    match msg {
        WM_NCDESTROY => drop(Rc::from_raw(ptr)),
        WM_NCHITTEST if edge == 0 => return LRESULT(HTTRANSPARENT as isize),
        WM_LBUTTONDOWN if edge >= 2 => {
            if let Ok(child) = GetParent(hwnd) {
                let mut r = RECT::default();
                let _ = GetClientRect(hwnd, &mut r);
                if (l.0 as i16 as i32) >= r.right - scale_dip_value(62, window_dpi_for_window(hwnd))
                {
                    let _ = PostMessageW(Some(child), CANCEL, WPARAM(edge - 2), LPARAM(0));
                }
            }
            return LRESULT(0);
        }
        WM_LBUTTONDOWN if edge == 1 => {
            if let Ok(child) = GetParent(hwnd) {
                if let Ok(host) = GetParent(child) {
                    post(host, child, Tool::More);
                }
            }
            return LRESULT(0);
        }
        WM_ERASEBKGND => return LRESULT(1),
        WM_PAINT | WM_PRINTCLIENT => {
            let mut ps = PAINTSTRUCT::default();
            let dc = if msg == WM_PAINT {
                BeginPaint(hwnd, &mut ps)
            } else {
                HDC(w.0 as *mut _)
            };
            let colors = (*ptr).borrow().clone();
            let mut r = RECT::default();
            let _ = GetClientRect(hwnd, &mut r);
            fill(dc, r, colors.panel);
            let mut buf = vec![0; GetWindowTextLengthW(hwnd).max(0) as usize + 1];
            let n = GetWindowTextW(hwnd, &mut buf);
            let font = CreateFontW(
                -scale_dip_value(13, window_dpi_for_window(hwnd)),
                0,
                0,
                0,
                FW_MEDIUM.0 as i32,
                0,
                0,
                0,
                DEFAULT_CHARSET,
                OUT_DEFAULT_PRECIS,
                CLIP_DEFAULT_PRECIS,
                CLEARTYPE_QUALITY,
                0,
                windows::core::w!("Segoe UI"),
            );
            let old = SelectObject(dc, font.into());
            SetBkMode(dc, TRANSPARENT);
            if edge >= 2 {
                let dpi = window_dpi_for_window(hwnd);
                let mut cancel = "取消".encode_utf16().collect::<Vec<_>>();
                let mut button = r;
                button.left = r.right - scale_dip_value(62, dpi);
                SetTextColor(dc, COLORREF(colors.primary));
                DrawTextW(
                    dc,
                    &mut cancel,
                    &mut button,
                    DT_SINGLELINE | DT_VCENTER | DT_CENTER,
                );
                r.left += scale_dip_value(10, dpi);
                r.right = button.left;
            }
            SetTextColor(dc, COLORREF(colors.text));
            DrawTextW(
                dc,
                &mut buf[..n.max(0) as usize],
                &mut r,
                DT_SINGLELINE | DT_VCENTER | DT_CENTER | DT_END_ELLIPSIS | DT_NOPREFIX,
            );
            SelectObject(dc, old);
            let _ = DeleteObject(font.into());
            if msg == WM_PAINT {
                let _ = EndPaint(hwnd, &ps);
            }
            return LRESULT(0);
        }
        _ => {}
    }
    DefSubclassProc(hwnd, msg, w, l)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_tools_leave_room_for_tabs_and_latency() {
        for dpi in [96, 120, 144, 192] {
            let dip = |n| scale_dip_value(n, dpi);
            for width in [620, 640, 919, 920, 1024, 1440] {
                let w = dip(width);
                let tools = buttons(w, dpi).collect::<Vec<_>>();
                assert_eq!(tools.len(), if width < 920 { 1 } else { TOOLS.len() });
                assert_eq!(tools[0].0, Tool::More);
                assert!(tools[0].1.right < tab_menu::latency_rect(w, dpi).left);
                let tabs = tab_menu::layout(w - reserved_width(w, dpi), dpi, 20, 18, 0);
                assert!(tabs.tabs().any(|(i, _)| i == 18));
                assert!(tabs.add.right < tools.last().unwrap().1.left);
                assert!(tools
                    .windows(2)
                    .all(|pair| pair[1].1.right <= pair[0].1.left));
            }
        }
    }

    #[test]
    fn overlay_updates_palette_without_replacing_its_window() {
        unsafe {
            let parent = CreateWindowExW(
                WINDOW_EX_STYLE::default(),
                windows::core::w!("STATIC"),
                None,
                WS_POPUP,
                0,
                0,
                640,
                240,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            let mut overlay = Overlay::default();
            let mut colors = NativeRdpAppearance::system();
            let text = "示例目录".repeat(60);
            let rect = rect_from_points(10, 10, 430, 42);
            overlay.update(parent, &colors, 0, rect, Some(&text));
            let handle = overlay.handle.unwrap();
            colors.panel ^= 0xffffff;
            overlay.update(parent, &colors, 0, rect, Some(&text));
            assert_eq!(overlay.handle, Some(handle));
            assert_eq!(*overlay.colors.as_ref().unwrap().borrow(), colors);
            assert_eq!(
                GetWindowTextLengthW(handle) as usize,
                text.encode_utf16().count()
            );
            DestroyWindow(parent).unwrap();
        }
    }

    #[test]
    fn tab_notices_are_independent_and_retired_with_the_child() {
        let a = HWND(1 as *mut _);
        let b = HWND(2 as *mut _);
        notice(a, "first");
        notice(b, "second");
        NOTICES.with(|n| assert_eq!(n.borrow()[&1].1, "first"));
        forget(a);
        NOTICES.with(|n| {
            assert!(!n.borrow().contains_key(&1));
            assert_eq!(n.borrow()[&2].1, "second");
        });
        forget(b);
    }

    #[test]
    fn nested_menu_commands_remain_distinct() {
        let items = vec![
            Entry::Sub {
                label: "按键".into(),
                icon: None,
                items: vec![item("切换窗口", Cmd::Combo(1), false)],
            },
            item("统计", Cmd::Stats, true),
            item("剪贴板同步", Cmd::Clipboard, true),
        ];
        let menu = tab_menu::Menu::tree(rows(items), NativeRdpAppearance::system(), 96).unwrap();
        assert_eq!(menu.selection(0), None);
        for (i, cmd) in [(2, Cmd::Combo(1)), (3, Cmd::Stats), (4, Cmd::Clipboard)] {
            assert_eq!(
                menu.selection(i)
                    .and_then(|id| Cmd::from_id(id.parse().unwrap())),
                Some(cmd)
            );
        }
        unsafe {
            let sub = GetSubMenu(menu.handle, 0);
            assert!(!sub.is_invalid());
            assert_eq!(GetMenuItemID(sub, 0), 2);
            assert_eq!(GetMenuItemID(menu.handle, 1), 3);
        }
    }
}
