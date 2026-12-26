//! Only the viewer bridge uses the upstream D3D11 types. The host owns the HWND.
use super::*;
mod clipboard;
mod game;
pub(super) mod toolbar;
use mxterm_uulan_viewer::{Options, Status, Viewer};
use std::{cell::RefCell, rc::Rc};
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Input::KeyboardAndMouse::{GetCapture, GetFocus, ReleaseCapture, SetCapture, SetFocus},
        Shell::{DefSubclassProc, SetWindowSubclass},
        WindowsAndMessaging::*,
    },
};

// A flip-model swap chain can synchronously message its owner during
// Present/ResizeBuffers. Reap finished renderers on the UI thread without
// blocking the host message loop or destroying the target prematurely.
pub(super) const REAP: usize = 0x554e;
thread_local! {
    static RETIRED: RefCell<Vec<(HWND, std::thread::JoinHandle<()>)>> = const { RefCell::new(Vec::new()) };
}

fn retire(child: HWND, viewer: &RefCell<Viewer>) {
    let Some(render) = viewer.borrow_mut().stop_rendering() else {
        return;
    };
    RETIRED.with(|q| q.borrow_mut().push((child, render)));
    game::unlock(child);
    unsafe {
        remove_activex_resize_subclasses(child);
        let _ = ShowWindow(child, SW_HIDE);
        if GetParent(child).map_or(true, |host| SetTimer(Some(host), REAP, 16, None) == 0) {
            drain();
        }
    }
}

pub(super) fn reap() -> bool {
    loop {
        let finished = RETIRED.with(|q| {
            let mut q = q.borrow_mut();
            let index = q.iter().position(|(_, worker)| worker.is_finished())?;
            Some(q.swap_remove(index))
        });
        let Some((child, worker)) = finished else {
            return RETIRED.with(|q| q.borrow().is_empty());
        };
        if worker.join().is_err() {
            eprintln!("[uulan] renderer panicked during shutdown");
        }
        unsafe {
            let _ = DestroyWindow(child);
        }
    }
}

// Startup rollback and final teardown may not have a running message loop.
// Service synchronous window messages only, leaving queued UI commands alone.
pub(super) fn drain() {
    while !reap() {
        unsafe {
            let _ = PeekMessageW(
                &mut MSG::default(),
                None,
                0,
                0,
                PM_NOREMOVE | PM_QS_SENDMESSAGE,
            );
        }
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
}

pub(super) const TIMER: usize = 0x554c;
const SUBCLASS: usize = 0x554c;
const DOWNLOAD: u32 = WM_APP + 53;
const PASTE_TIMER: usize = 0x554d;

// Each desktop host runs its own message loop. Keep the native window styles intact
// so that switching back to an ActiveX tab also restores its usual DWM behaviour.
thread_local! {
    static PLACEMENT: std::cell::Cell<Option<(HWND, WINDOWPLACEMENT)>> = const { std::cell::Cell::new(None) };
}

pub(super) fn captured(host: HWND) -> bool {
    game::owner()
        .is_some_and(|child| unsafe { GetParent(child).is_ok_and(|parent| parent == host) })
}

pub(super) fn fullscreen(hwnd: HWND) -> bool {
    PLACEMENT.with(|p| p.get().is_some_and(|(owner, _)| owner == hwnd))
}

pub(super) fn restore(hwnd: HWND) {
    if !fullscreen(hwnd) {
        return;
    }
    if let Some((_, placement)) = PLACEMENT.with(|p| p.take()) {
        unsafe {
            let _ = SetWindowPlacement(hwnd, &placement);
            let _ = SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_FRAMECHANGED | SWP_NOZORDER | SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
}

unsafe fn enter_fullscreen(hwnd: HWND) -> windows::core::Result<()> {
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    GetMonitorInfoW(monitor, &mut info).ok()?;
    let mut placement = WINDOWPLACEMENT {
        length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
        ..Default::default()
    };
    GetWindowPlacement(hwnd, &mut placement)?;
    if IsZoomed(hwnd).as_bool() {
        let _ = ShowWindow(hwnd, SW_RESTORE);
    }
    PLACEMENT.with(|p| p.set(Some((hwnd, placement))));
    let r = info.rcMonitor;
    SetWindowPos(
        hwnd,
        Some(HWND_TOP),
        r.left,
        r.top,
        r.right - r.left,
        r.bottom - r.top,
        SWP_FRAMECHANGED,
    )
}

pub(super) unsafe fn shortcut(
    hwnd: HWND,
    session: Option<&ActiveXHostSession>,
    message: &MSG,
    keys: &mut [bool; 256],
) -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetKeyState, VK_CONTROL, VK_MENU, VK_RETURN, VK_RMENU, VK_SHIFT,
    };
    let Some(held) = keys.get_mut(message.wParam.0) else {
        return false;
    };
    if matches!(message.message, WM_KEYUP | WM_SYSKEYUP) {
        return std::mem::take(held);
    }
    if !matches!(message.message, WM_KEYDOWN | WM_SYSKEYDOWN) {
        return false;
    }
    if message.lParam.0 & (1 << 30) != 0 {
        return *held;
    }
    *held = false;
    // Windows also reports Ctrl+Alt while typing with AltGr.
    if GetKeyState(VK_RMENU.0 as i32) < 0 {
        return false;
    }
    if let Some(s) = session.filter(|s| {
        matches!(s.client, DesktopClient::Uulan(_))
            && s.connection.display_ready()
            && message.hwnd == s.control_hwnd
    }) {
        if clipboard::focused(s.control_hwnd)
            && GetKeyState(VK_CONTROL.0 as i32) < 0
            && GetKeyState(VK_MENU.0 as i32) < 0
            && GetKeyState(VK_SHIFT.0 as i32) < 0
        {
            if let Some(action) = char::from_u32(message.wParam.0 as u32)
                .and_then(mxterm_uulan_viewer::session_ui::hotkey)
            {
                *held = true;
                toolbar::post_action(hwnd, s.control_hwnd, action);
                return true;
            }
        }
    }
    if message.wParam.0 != VK_RETURN.0 as usize {
        return false;
    }
    let Some(DesktopClient::Uulan(surface)) = session.map(|s| &s.client) else {
        return false;
    };
    let exiting = fullscreen(hwnd)
        && GetForegroundWindow() == hwnd
        && (message.hwnd == hwnd || IsChild(hwnd, message.hwnd).as_bool());
    if (!exiting
        && !session.is_some_and(|s| {
            s.connection.display_ready()
                && message.hwnd == s.control_hwnd
                && clipboard::focused(s.control_hwnd)
        }))
        || GetKeyState(VK_CONTROL.0 as i32) >= 0
        || GetKeyState(VK_MENU.0 as i32) >= 0
    {
        return false;
    }
    surface.viewer.borrow().release();
    surface.viewer.borrow_mut().blur_clipboard();
    *held = true;
    if fullscreen(hwnd) || enter_fullscreen(hwnd).is_err() {
        restore(hwnd);
    }
    true
}

pub(super) struct Surface {
    viewer: Rc<RefCell<Viewer>>,
    overlays: toolbar::Overlays,
    start_fullscreen: std::cell::Cell<bool>,
}
impl Surface {
    pub fn create(parent: HWND, options: Options) -> Result<(HWND, Self), AppError> {
        let (w, h) = rdp_content_size_for_window(parent).unwrap_or((800, 600));
        let (w, h) = (w.max(1), h.max(1));
        unsafe {
            let child = CreateWindowExW(
                WINDOW_EX_STYLE::default(),
                windows::core::w!("STATIC"),
                None,
                WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN | WINDOW_STYLE(0x100),
                0,
                0,
                w,
                h,
                Some(parent),
                None,
                None,
                None,
            )
            .map_err(|e| activex_error("uulan_window_failed", "无法创建 UULAN 画面。", e))?;
            // Only the video child forwards physical keys. Leave local dialogs and RDP
            // on the same thread associated with their own input contexts.
            let _ = windows::Win32::UI::Input::Ime::ImmAssociateContext(child, Default::default());
            let start_fullscreen = std::cell::Cell::new(options.video.fullscreen);
            let viewer = match Viewer::new(child.0 as isize, (w as u32, h as u32), options) {
                Ok(v) => Rc::new(RefCell::new(v)),
                Err(e) => {
                    let _ = DestroyWindow(child);
                    return Err(AppError::new(
                        "uulan_renderer_failed",
                        "无法初始化 UULAN 视频，请检查 Direct3D 11 支持。",
                        e,
                        true,
                    ));
                }
            };
            windows::Win32::UI::Shell::DragAcceptFiles(child, true);
            // The subclass owns one strong reference until WM_NCDESTROY.
            let raw = Rc::into_raw(viewer.clone());
            if !SetWindowSubclass(child, Some(subclass), SUBCLASS, raw as usize).as_bool() {
                drop(Rc::from_raw(raw));
                retire(child, &viewer);
                return Err(AppError::new(
                    "uulan_input_failed",
                    "无法初始化 UULAN 输入。",
                    "SetWindowSubclass failed",
                    true,
                ));
            }
            Ok((
                child,
                Self {
                    viewer,
                    overlays: Default::default(),
                    start_fullscreen,
                },
            ))
        }
    }
    pub(super) fn retire(&self, child: HWND) {
        retire(child, &self.viewer);
    }
    pub fn visible(&self, visible: bool) {
        self.viewer.borrow_mut().visible(visible)
    }
}

// No global hook. Input only goes to the foreground tab. Never hold a RefCell borrow
// across a focus or capture change, since either can dispatch a nested message.
unsafe extern "system" fn subclass(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
    _: usize,
    data: usize,
) -> LRESULT {
    let ptr = data as *const RefCell<Viewer>;
    if msg == WM_NCDESTROY {
        game::unlock(hwnd);
        toolbar::forget(hwnd);
        drop(Rc::from_raw(ptr));
        return DefSubclassProc(hwnd, msg, w, l);
    }
    Rc::increment_strong_count(ptr);
    let v = Rc::from_raw(ptr);
    let x = l.0 as i16 as i32;
    let y = (l.0 >> 16) as i16 as i32;
    match msg {
        DOWNLOAD => {
            let pending = v.borrow_mut().take_download();
            if let Some(browser) = pending.filter(|_| clipboard::focused(hwnd)) {
                let Ok(host) = GetParent(hwnd) else {
                    return LRESULT(0);
                };
                let ptr = GetWindowLongPtrW(host, GWLP_USERDATA) as *const ActiveXHostWindowState;
                let Some(session) = ptr
                    .as_ref()
                    .and_then(|state| state.sessions.get(state.active_index))
                    .filter(|s| s.control_hwnd == hwnd && s.connection.display_ready())
                else {
                    return LRESULT(0);
                };
                let c = session.feedback.colors();
                let palette = [
                    c.chrome_fill.unwrap_or(c.panel),
                    c.panel,
                    c.text,
                    c.muted,
                    c.danger,
                ];
                game::unlock(hwnd);
                if let Err(e) = browser.open(host.0 as isize, palette) {
                    toolbar::notice(hwnd, e)
                }
            }
            return LRESULT(0);
        }
        toolbar::CANCEL => {
            v.borrow_mut().cancel_transfer(Some(w.0 == 0));
            return LRESULT(0);
        }
        WM_DROPFILES => {
            let paths = mxterm_uulan_viewer::dropped(w.0);
            if IsWindowVisible(hwnd).as_bool() {
                v.borrow_mut().send_paths(paths);
            }
            return LRESULT(0);
        }
        WM_INPUT if clipboard::focused(hwnd) && v.borrow().game() => game::motion(l, &v.borrow()),
        WM_SIZE => v
            .borrow()
            .resize(l.0 as u16 as u32, (l.0 >> 16) as u16 as u32),
        WM_KILLFOCUS | WM_CANCELMODE => {
            game::unlock(hwnd);
            let _ = KillTimer(Some(hwnd), PASTE_TIMER);
            v.borrow_mut().blur_clipboard();
            v.borrow().release();
            if GetCapture() == hwnd {
                let _ = ReleaseCapture();
            }
        }
        WM_CAPTURECHANGED => {
            if l.0 != 0 || GetFocus() != hwnd {
                v.borrow_mut().blur_clipboard();
                v.borrow().release();
            }
        }
        WM_SETCURSOR if l.0 as u16 == HTCLIENT as u16 => {
            if v.borrow().hide_cursor() && clipboard::focused(hwnd) {
                SetCursor(None);
                return LRESULT(1);
            }
            if let Some(cursor) = v.borrow_mut().cursor() {
                SetCursor(Some(HCURSOR(cursor as *mut _)));
                return LRESULT(1);
            }
        }
        WM_ERASEBKGND => return LRESULT(1),
        WM_PAINT => {
            let _ = windows::Win32::Graphics::Gdi::ValidateRect(Some(hwnd), None);
            return LRESULT(0);
        }
        WM_GETDLGCODE => return LRESULT(DLGC_WANTALLKEYS as isize),
        WM_TIMER if w.0 == PASTE_TIMER => {
            let _ = KillTimer(Some(hwnd), PASTE_TIMER);
            if clipboard::focused(hwnd) {
                v.borrow().flush_paste()
            } else {
                v.borrow().release()
            }
            return LRESULT(0);
        }
        WM_KEYDOWN | WM_KEYUP | WM_SYSKEYDOWN | WM_SYSKEYUP if GetFocus() == hwnd => {
            if w.0 == 0x73 && msg == WM_SYSKEYDOWN {
                return DefSubclassProc(hwnd, msg, w, l);
            }
            let raw = ((l.0 >> 16) & 255) as u16;
            let code = match w.0 {
                0x90 => 0x45,   // Num Lock
                0x13 => 0xe11d, // Pause
                _ if raw != 0 && raw != 0x36 && l.0 & (1 << 24) != 0 => raw | 0xe000,
                _ => raw,
            };
            if code != 0 {
                let down = matches!(msg, WM_KEYDOWN | WM_SYSKEYDOWN);
                if down && l.0 & (1 << 30) == 0 && v.borrow().paste_key(code) {
                    match clipboard::paste(hwnd, &v, code) {
                        Ok(clipboard::Paste::Text) => {
                            // The protocol has no clipboard ACK. Don't block the host message loop.
                            if SetTimer(Some(hwnd), PASTE_TIMER, 40, None) == 0 {
                                v.borrow().flush_paste()
                            }
                        }
                        Ok(clipboard::Paste::Media) => {
                            if v.borrow().paste_deferred() {
                                v.borrow().key(code, down);
                            }
                            return LRESULT(0);
                        }
                        Ok(clipboard::Paste::Local) => {}
                        Err(reason) => {
                            eprintln!("[uulan] {reason}");
                            toolbar::notice(hwnd, reason);
                            return LRESULT(0);
                        }
                    }
                }
                v.borrow().key(code, down);
            }
            return LRESULT(0);
        }
        WM_MOUSEMOVE => v.borrow().pointer(x, y, None),
        WM_LBUTTONDOWN | WM_LBUTTONUP | WM_RBUTTONDOWN | WM_RBUTTONUP | WM_MBUTTONDOWN
        | WM_MBUTTONUP | WM_LBUTTONDBLCLK | WM_RBUTTONDBLCLK | WM_MBUTTONDBLCLK => {
            let button = match msg {
                WM_LBUTTONDOWN | WM_LBUTTONUP | WM_LBUTTONDBLCLK => 0,
                WM_RBUTTONDOWN | WM_RBUTTONUP | WM_RBUTTONDBLCLK => 1,
                _ => 2,
            };
            let down = !matches!(msg, WM_LBUTTONUP | WM_RBUTTONUP | WM_MBUTTONUP);
            if down {
                let _ = SetFocus(Some(hwnd));
                SetCapture(hwnd);
            }
            v.borrow().pointer(x, y, Some((button, down)));
            if !down && w.0 & 0x13 == 0 && GetCapture() == hwnd {
                let _ = ReleaseCapture();
            }
            return LRESULT(0);
        }
        WM_MOUSEWHEEL | WM_MOUSEHWHEEL => {
            let d = (w.0 >> 16) as i16;
            if msg == WM_MOUSEWHEEL {
                v.borrow().scroll(0, d)
            } else {
                v.borrow().scroll(d, 0)
            }
            return LRESULT(0);
        }
        _ => {}
    }
    DefSubclassProc(hwnd, msg, w, l)
}

pub(super) fn visibility(hwnd: HWND, state: &ActiveXHostWindowState) {
    let shown = unsafe { !IsIconic(hwnd).as_bool() && IsWindowVisible(hwnd).as_bool() };
    for (index, s) in state.sessions.iter().enumerate() {
        if let DesktopClient::Uulan(surface) = &s.client {
            if !shown || index != state.active_index {
                game::unlock(s.control_hwnd);
            }
            surface.visible(shown && index == state.active_index);
        }
    }
}

pub(super) fn poll(hwnd: HWND, state: &mut ActiveXHostWindowState) {
    use connection_state::{ConnectionEvent, Phase};
    let before = active_latency(state);
    let mut refresh = false;
    let mut live = false;
    let mut exit_fullscreen = false;
    for (idx, s) in state.sessions.iter_mut().enumerate() {
        let DesktopClient::Uulan(surface) = &s.client else {
            continue;
        };
        if matches!(s.connection.phase, Phase::Stopped(_)) {
            continue;
        }
        live = true;
        let old = s.connection.phase.key();
        let focused =
            idx == state.active_index && state.menu.is_none() && clipboard::focused(s.control_hwnd);
        let status = surface.viewer.borrow_mut().poll(focused);
        if focused
            && matches!(status, Status::Ready(_))
            && surface.viewer.borrow().game()
            && state.menu.is_none()
        {
            if !game::lock(s.control_hwnd) {
                game::unlock(s.control_hwnd);
                surface
                    .viewer
                    .borrow_mut()
                    .command(mxterm_uulan_viewer::session_ui::Cmd::Game);
                toolbar::notice(s.control_hwnd, "无法锁定鼠标，已退出游戏模式");
            }
        } else {
            game::unlock(s.control_hwnd);
        }
        if let Some(text) = surface.viewer.borrow().take_notice() {
            toolbar::notice(s.control_hwnd, text);
        }
        let image = surface.viewer.borrow_mut().take_image();
        if let Some((seq, image)) = image.filter(|_| focused && clipboard::focused(s.control_hwnd))
        {
            if let Err(e) =
                mxterm_uulan_viewer::receive_image(s.control_hwnd.0 as isize, image, seq)
            {
                toolbar::notice(s.control_hwnd, e)
            }
        }
        let copied = surface.viewer.borrow_mut().take_copy();
        if let Some(text) = copied {
            if let Err(reason) = clipboard::copy(s.control_hwnd, &text) {
                eprintln!("[uulan] {reason}");
                toolbar::notice(s.control_hwnd, reason);
            }
        }
        match status {
            Status::Connecting => continue,
            Status::Ready(ms) => {
                // Consume once. Never take over the host after reconnect or a background launch.
                if surface.start_fullscreen.replace(false)
                    && idx == state.active_index
                    && state.menu.is_none()
                    && state.menu_load.is_none()
                    && !fullscreen(hwnd)
                    && unsafe { GetForegroundWindow() == hwnd && !IsIconic(hwnd).as_bool() }
                {
                    toolbar::post_start_fullscreen(hwnd, s.control_hwnd);
                }
                if !s.connection.display_ready() {
                    s.connection.apply(ConnectionEvent::LoginComplete);
                }
                s.connection
                    .apply(ConnectionEvent::Rtt((ms > 0).then_some(ms)));
            }
            Status::Reconnecting => s.connection.apply(ConnectionEvent::Reconnecting),
            Status::Failed(msg) => {
                exit_fullscreen |= idx == state.active_index;
                s.connection.phase = Phase::Stopped(msg);
            }
        }
        // Open outside the poll loop. A shell window can synchronously change focus.
        if focused && surface.viewer.borrow().download_ready() {
            if unsafe { PostMessageW(Some(s.control_hwnd), DOWNLOAD, WPARAM(0), LPARAM(0)) }
                .is_err()
            {
                surface.viewer.borrow_mut().take_download();
                toolbar::notice(s.control_hwnd, "无法打开下载窗口");
            }
        }
        if idx == state.active_index {
            surface.overlays.update(
                hwnd,
                s.control_hwnd,
                &surface.viewer,
                s.feedback.colors(),
                s.connection.display_ready(),
                state.menu.is_some(),
            );
        }
        if old != s.connection.phase.key() {
            emit_native_phase(&state.app, s);
            refresh |= idx == state.active_index;
        }
    }
    if exit_fullscreen {
        restore(hwnd);
    }
    if !live {
        unsafe {
            let _ = KillTimer(Some(hwnd), TIMER);
        }
    }
    if !refresh && state.mouse_captured != captured(hwnd) {
        state.mouse_captured = captured(hwnd);
        layout_native_host_resize_grips(hwnd, &state.resize_grips);
    }
    if refresh {
        sync_native_tab_range(hwnd, state);
        invalidate_activex_host_window(hwnd);
        refresh_activex_connection_feedback(hwnd, state);
    }
    if before != active_latency(state) {
        invalidate_native_latency(hwnd);
    }
}

pub(super) fn retry(hwnd: HWND, s: &mut ActiveXHostSession) -> Result<(), AppError> {
    let DesktopClient::Uulan(old) = &s.client else {
        unreachable!()
    };
    let mut options = old.viewer.borrow().options().clone();
    options.video.fullscreen = old.start_fullscreen.get();
    let (child, surface) = Surface::create(hwnd, options)?;
    if let Err(e) = tab_surface::present(hwnd, child, s.control_hwnd) {
        surface.retire(child);
        return Err(activex_error(
            "uulan_retry_failed",
            "无法显示新的远程画面。",
            e,
        ));
    }
    let previous = std::mem::replace(&mut s.control_hwnd, child);
    old.retire(previous);
    s.client = DesktopClient::Uulan(surface);
    s.connection = connection_state::ConnectionState::viewer();
    install_activex_resize_subclasses(child, hwnd);
    unsafe {
        SetTimer(Some(hwnd), TIMER, 80, None);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::{TcpListener, UdpSocket},
        thread,
        time::{Duration, Instant},
    };

    #[test]
    fn local_shortcuts_consume_only_their_own_repeat_and_keyup() {
        let mut keys = [false; 256];
        keys[71] = true;
        let mut msg = MSG {
            message: WM_SYSKEYDOWN,
            wParam: WPARAM(71),
            lParam: LPARAM(1 << 30),
            ..Default::default()
        };
        unsafe {
            assert!(shortcut(HWND::default(), None, &msg, &mut keys));
            msg.message = WM_KEYUP;
            msg.wParam = WPARAM(72);
            assert!(!shortcut(HWND::default(), None, &msg, &mut keys));
            msg.wParam = WPARAM(71);
            assert!(shortcut(HWND::default(), None, &msg, &mut keys));
            assert!(!shortcut(HWND::default(), None, &msg, &mut keys));
        }
    }

    // Only creates a loopback host and an off-screen window. No real desktop capture.
    #[test]
    #[ignore = "Windows GPU and ffmpeg on PATH required"]
    fn uulan_loopback_presents_h264_and_routes_input_only_to_visible_tab() {
        let sample = std::process::Command::new("ffmpeg")
            .args([
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=320x240:r=60",
                "-frames:v",
                "1",
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-tune",
                "zerolatency",
                "-f",
                "h264",
                "-",
            ])
            .output()
            .unwrap();
        assert!(sample.status.success() && (1..1376).contains(&sample.stdout.len()));
        let timeout = Duration::from_secs(10);
        let host = |expected_key: u8| {
            let sample = sample.stdout.clone();
            let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            let peer = thread::spawn(move || {
                for attempt in 0..2 {
                    let udp = UdpSocket::bind(("127.0.0.1", 0)).unwrap();
                    udp.set_read_timeout(Some(timeout)).unwrap();
                    let (mut stream, _) = listener.accept().unwrap();
                    stream.set_read_timeout(Some(timeout)).unwrap();
                    let read = |s: &mut std::net::TcpStream| {
                        let mut len = [0; 4];
                        s.read_exact(&mut len).unwrap();
                        let mut body = vec![0; u32::from_le_bytes(len) as usize];
                        s.read_exact(&mut body).unwrap();
                        body
                    };
                    let hello = read(&mut stream);
                    assert_eq!(&hello[..3], &[1, 2, 0]);
                    assert_eq!(&hello[3..5], &2560u16.to_le_bytes());
                    assert_eq!(&hello[5..7], &1440u16.to_le_bytes());
                    assert_eq!(&hello[9..13], &42000u32.to_le_bytes());
                    assert_ne!(hello[14] & 4, 0, "request clipboard on every handshake");
                    assert_eq!(&hello[15..19], &7u32.to_le_bytes());
                    assert_eq!(&hello[21..25], b"test");
                    let mut ack = vec![2, 0, 42, 0, 0, 0];
                    ack.extend(udp.local_addr().unwrap().port().to_le_bytes());
                    ack.extend([
                        64, 1, 240, 0, 60, 0, 0x80, 0xbb, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0,
                    ]);
                    let allowed = expected_key == 30 || attempt == 0;
                    assert_eq!(
                        hello[14] & 0x74,
                        0x74,
                        "request virtual clipboard and browsing"
                    );
                    assert_ne!(
                        &hello[29..35],
                        &[0; 6],
                        "include the current monitor for virtual displays"
                    );
                    ack[19] = if allowed { 0x74 } else { 0 };
                    ack[26] = u8::from(expected_key == 32);
                    stream.write_all(&(ack.len() as u32).to_le_bytes()).unwrap();
                    stream.write_all(&ack).unwrap();
                    let mut cursor = vec![7, 1, 0, 0, 0, 0, 0, 0, 0, 8, 0, 8, 0];
                    cursor.extend([255; 8 * 8 * 4]);
                    stream
                        .write_all(&(cursor.len() as u32).to_le_bytes())
                        .unwrap();
                    stream.write_all(&cursor).unwrap();
                    let mut buf = [0; 256];
                    let target = loop {
                        let (_, addr) = udp.recv_from(&mut buf).unwrap();
                        if buf[2] == 0x11 {
                            break addr;
                        }
                    };
                    for id in 1..=12u32 {
                        let mut key = vec![0x53, 0x4c, 0x10, 1, 42, 0, 0, 0];
                        key.extend(id.to_le_bytes());
                        key.extend([0, 0, 1, 0]);
                        key.extend([0; 8]);
                        key.extend(&sample);
                        udp.send_to(&key, target).unwrap();
                        thread::sleep(Duration::from_millis(17));
                    }
                    let mut keys = Vec::new();
                    let mut pasted = false;
                    let mut hidden = false;
                    loop {
                        let msg = read(&mut stream);
                        match msg[0] {
                            10 => {
                                assert!(allowed && !pasted);
                                assert_eq!(msg[1], 0);
                                assert_eq!(&msg[2..], "文本\n✓".as_bytes());
                                pasted = true;
                            }
                            3 => {
                                if msg[1] == 0x2f && msg[3] == 1 {
                                    assert_eq!(pasted, allowed, "clipboard must precede V");
                                    // A host refusing clipboard sync mustn't be able to write.
                                    stream.write_all(&[4, 0, 0, 0, 10, 0, b'o', b'k']).unwrap();
                                }
                                keys.push(msg[1])
                            }
                            13 if msg[1] == 0 && !keys.is_empty() => hidden = true,
                            9 if hidden => break,
                            _ => {}
                        }
                    }
                    let ctrl = if expected_key == 30 { 0x5b } else { 0x1d };
                    assert_eq!(
                        keys,
                        if allowed {
                            vec![
                                ctrl,
                                0x2f,
                                0x2f,
                                ctrl,
                                ctrl,
                                ctrl,
                                expected_key,
                                expected_key,
                            ]
                        } else {
                            vec![ctrl, 0x2f, 0x2f, ctrl, expected_key, expected_key]
                        }
                    );
                    if attempt == 0 {
                        // Lose TCP on the first attempt, explicitly end the reconnected session.
                        continue;
                    }
                    stream.write_all(&[2, 0, 0, 0, 11, 2]).unwrap();
                    // The next tab switch can already have queued visibility and viewport
                    // messages. Closing with unread input can reset TCP before BYE arrives.
                    stream.shutdown(std::net::Shutdown::Write).unwrap();
                    std::io::copy(&mut stream, &mut std::io::sink()).unwrap();
                }
            });
            (port, peer)
        };
        let (port, peer) = host(30);
        let (second_port, second_peer) = host(32);
        unsafe {
            let parent = CreateWindowExW(
                WINDOW_EX_STYLE::default(),
                windows::core::w!("STATIC"),
                None,
                WS_POPUP,
                -4096,
                -4096,
                400,
                320,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            let original = rdp_content_rect_for_window(parent);
            enter_fullscreen(parent).unwrap();
            assert_eq!(rdp_chrome_height_for_window(parent), 0);
            restore(parent);
            assert_eq!(rdp_content_rect_for_window(parent), original);
            let create = |port| {
                Surface::create(
                    parent,
                    Options {
                        host: "127.0.0.1".into(),
                        port,
                        password: "test".into(),
                        display_id: 7,
                        video: crate::connections::UulanConfig {
                            audio: Some(false),
                            show_stats: Some(false),
                            chroma_444: Some(false),
                            h264: true,
                            resolution: crate::connections::UulanResolution::R1440,
                            quality: crate::connections::UulanQuality::Custom,
                            custom_mbps: 42,
                            ..Default::default()
                        }
                        .video(&Default::default()),
                    },
                )
                .unwrap()
            };
            let context = |window| {
                use windows::Win32::UI::Input::Ime::{ImmGetContext, ImmReleaseContext};
                let ime = ImmGetContext(window);
                if !ime.is_invalid() {
                    assert!(ImmReleaseContext(window, ime).as_bool());
                }
                ime
            };
            let parent_ime = context(parent);
            let tabs = [create(port), create(second_port)];
            assert_eq!(context(parent), parent_ime);
            for (child, _) in &tabs {
                assert!(context(*child).is_invalid(), "local IME on remote surface");
            }
            let mut active = 0;
            let mut sent = [0, 0];
            let mut reconnecting = [false; 2];
            let mut ended = [false; 2];
            let _ = ShowWindow(tabs[0].0, SW_SHOWNA);
            tabs[0].1.visible(true);
            let start = Instant::now();
            while !ended.iter().all(|v| *v) {
                let mut msg = MSG::default();
                while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    DispatchMessageW(&msg);
                }
                for (idx, (child, surface)) in tabs.iter().enumerate() {
                    let status = surface.viewer.borrow_mut().poll(idx == active);
                    match status {
                        Status::Ready(_)
                            if idx == active && (sent[idx] == 0 || reconnecting[idx]) =>
                        {
                            reconnecting[idx] = false;
                            let key = if idx == 0 { 30 } else { 32 };
                            assert!(surface.viewer.borrow_mut().cursor().is_some());
                            {
                                let mut v = surface.viewer.borrow_mut();
                                let allowed = idx == 0 || sent[idx] == 0;
                                assert_eq!(v.clipboard_on(), allowed);
                                assert_eq!(v.can_browse(), allowed);
                                if allowed {
                                    assert_eq!(v.clipboard_label(), "剪贴板同步");
                                }
                                assert!(!v.paste_key(0x2f));
                                v.key(0x1d, true);
                                assert!(!v.paste_text(0x2e, "invalid gesture"));
                                assert!(!v.paste_text(0x2f, &"x".repeat(1 << 20)));
                                assert_eq!(v.paste_text(0x2f, "文本\n✓"), allowed);
                                v.key(0x2f, true);
                                v.key(0x2f, false);
                                v.key(0x1d, false);
                                v.flush_paste();
                                let deadline = Instant::now() + Duration::from_millis(800);
                                let mut copied = None;
                                while Instant::now() < deadline {
                                    thread::sleep(Duration::from_millis(10));
                                    assert!(matches!(v.poll(true), Status::Ready(_)));
                                    copied = v.take_copy();
                                    if copied.is_some() {
                                        break;
                                    }
                                }
                                assert_eq!(copied.as_deref(), allowed.then_some("ok"));
                                assert!(v.take_copy().is_none());
                                if allowed {
                                    v.key(0x1d, true);
                                    assert!(v
                                        .paste_media(
                                            0x2f,
                                            mxterm_uulan_viewer::LocalPaste::Image(
                                                include_bytes!("../../icons/32x32.png").to_vec()
                                            )
                                        )
                                        .unwrap());
                                    v.key(0x2f, true);
                                    assert!(v.paste_deferred());
                                    v.blur_clipboard();
                                    assert!(!v.paste_deferred());
                                }
                                v.command(mxterm_uulan_viewer::session_ui::Cmd::Stats);
                                assert!(v.options().video.show_stats);
                                v.command(mxterm_uulan_viewer::session_ui::Cmd::Stats);
                            }
                            surface.viewer.borrow().key(key, true);
                            sent[idx] += 1;
                            let next = 1 - idx;
                            tab_surface::present(parent, tabs[next].0, *child).unwrap();
                            surface.visible(false);
                            assert!(!surface.viewer.borrow().paste_text(0x2f, "hidden"));
                            assert!(surface.viewer.borrow_mut().cursor().is_none());
                            surface.viewer.borrow().key(31, true);
                            // Mark the end of this input batch even if the tab stays hidden.
                            surface.viewer.borrow().release();
                            tabs[next].1.visible(true);
                            active = next;
                        }
                        Status::Reconnecting => reconnecting[idx] = true,
                        Status::Failed(e) if sent[idx] == 2 && e.contains("结束") => {
                            ended[idx] = true
                        }
                        Status::Failed(e) => panic!("{e}"),
                        _ => {}
                    }
                }
                assert!(
                    start.elapsed() < timeout,
                    "tabs stalled: {sent:?}, {ended:?}"
                );
                thread::sleep(Duration::from_millis(10));
            }
            peer.join().unwrap();
            second_peer.join().unwrap();
            for (child, surface) in &tabs {
                surface.retire(*child);
            }
            drain();
            for (child, _) in &tabs {
                assert!(!IsWindow(Some(*child)).as_bool());
            }
            drop(tabs);
            DestroyWindow(parent).unwrap();
        }
    }
}
