//! Inline feedback in the existing RDP host. The ActiveX control stays alive underneath.
use super::{
    connection_state::{ConnectionState, Phase},
    scale_dip_value, to_wide_null, window_dpi_for_window, NativeRdpAppearance,
};
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::SystemServices::{
    SS_CENTER, SS_CENTERIMAGE, SS_ENDELLIPSIS, SS_NOPREFIX,
};
use windows::Win32::UI::Controls::{DRAWITEMSTRUCT, ODS_FOCUS, ODS_SELECTED};
use windows::Win32::UI::WindowsAndMessaging::*;

pub const RETRY_MESSAGE: u32 = WM_APP + 44;
pub const SHOW_LOGIN_MESSAGE: u32 = WM_APP + 46;
const RETRY_ID: usize = 3;
const SHOW_LOGIN_ID: usize = 5;
const RETRY_LABEL: &str = "重试连接 (&R)";
const SHOW_LOGIN_LABEL: &str = "显示登录界面 (&L)";
pub const ANIMATION_TIMER: usize = 0x4d58_5245;

struct PaintState {
    colors: NativeRdpAppearance,
    brush: HBRUSH,
    frame: usize,
    waiting: bool,
    dots: RECT,
}

impl Drop for PaintState {
    fn drop(&mut self) {
        unsafe {
            let _ = DeleteObject(self.brush.into());
        }
    }
}

pub struct FeedbackPanel {
    pub hwnd: HWND,
    name: HWND,
    title: HWND,
    detail: HWND,
    retry: HWND,
    show_login: HWND,
    fonts: [HFONT; 3],
    elapsed: u64,
    font_dpi: u32,
    detail_text: String,
    // Stable address until the child HWND has been destroyed.
    paint: Box<PaintState>,
}

impl NativeRdpAppearance {
    pub(super) fn system() -> Self {
        unsafe {
            Self {
                chrome_fill: None,
                chrome_active: Some(GetSysColor(COLOR_BTNFACE)),
                panel: GetSysColor(COLOR_WINDOW),
                text: GetSysColor(COLOR_WINDOWTEXT),
                muted: GetSysColor(COLOR_WINDOWTEXT),
                line: GetSysColor(COLOR_WINDOWFRAME),
                primary: GetSysColor(COLOR_HIGHLIGHT),
                danger: GetSysColor(COLOR_WINDOWTEXT),
                reduced_motion: true,
            }
        }
    }
}

impl FeedbackPanel {
    pub fn new(
        parent: HWND,
        appearance: Option<NativeRdpAppearance>,
    ) -> windows::core::Result<Self> {
        unsafe {
            let colors = appearance.unwrap_or_else(NativeRdpAppearance::system);
            let mut paint = Box::new(PaintState {
                brush: CreateSolidBrush(COLORREF(colors.panel)),
                colors,
                frame: 0,
                waiting: true,
                dots: RECT::default(),
            });
            let instance = GetModuleHandleW(None)?;
            let class = WNDCLASSW {
                lpfnWndProc: Some(wndproc),
                hInstance: instance.into(),
                lpszClassName: w!("mXtermRdpConnectionFeedback"),
                hCursor: LoadCursorW(None, IDC_ARROW)?,
                ..Default::default()
            };
            RegisterClassW(&class);
            let hwnd = CreateWindowExW(
                WS_EX_CONTROLPARENT,
                class.lpszClassName,
                w!("远程桌面连接状态"),
                WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                0,
                0,
                1,
                1,
                Some(parent),
                None,
                Some(instance.into()),
                None,
            )?;
            SetWindowLongPtrW(
                hwnd,
                GWLP_USERDATA,
                paint.as_mut() as *mut PaintState as isize,
            );
            let child = |class, text, style, id| {
                CreateWindowExW(
                    WINDOW_EX_STYLE::default(),
                    class,
                    text,
                    WS_CHILD | WS_VISIBLE | style,
                    0,
                    0,
                    1,
                    1,
                    Some(hwnd),
                    Some(HMENU(id as *mut _)),
                    Some(instance.into()),
                    None,
                )
            };
            // Construct the owner before any fallible child creation so partial failures clean up.
            let mut panel = Self {
                hwnd,
                name: HWND::default(),
                title: HWND::default(),
                detail: HWND::default(),
                retry: HWND::default(),
                show_login: HWND::default(),
                fonts: [HFONT::default(); 3],
                elapsed: 0,
                font_dpi: 0,
                detail_text: String::new(),
                paint,
            };
            let label =
                WINDOW_STYLE(SS_CENTER.0 | SS_CENTERIMAGE.0 | SS_NOPREFIX.0 | SS_ENDELLIPSIS.0);
            panel.name = child(w!("STATIC"), w!(""), label, 4)?;
            panel.title = child(w!("STATIC"), w!(""), label, 1)?;
            panel.detail = child(w!("STATIC"), w!(""), label, 2)?;
            let action = |label: &str, id| {
                child(
                    w!("BUTTON"),
                    PCWSTR(to_wide_null(label).as_ptr()),
                    WS_TABSTOP | WINDOW_STYLE(BS_OWNERDRAW as u32),
                    id,
                )
            };
            panel.retry = action(RETRY_LABEL, RETRY_ID)?;
            panel.show_login = action(SHOW_LOGIN_LABEL, SHOW_LOGIN_ID)?;
            Ok(panel)
        }
    }

    pub(super) fn set_colors(&mut self, colors: &NativeRdpAppearance) {
        if self.paint.colors == *colors {
            return;
        }
        unsafe {
            let brush = CreateSolidBrush(COLORREF(colors.panel));
            if brush.is_invalid() {
                eprintln!("[rdp] could not update feedback brush");
                return;
            }
            let old = std::mem::replace(&mut self.paint.brush, brush);
            self.paint.colors = colors.clone();
            let _ = DeleteObject(old.into());
            let _ = RedrawWindow(
                Some(self.hwnd),
                None,
                None,
                RDW_INVALIDATE | RDW_ALLCHILDREN,
            );
        }
    }

    pub(super) fn colors(&self) -> &NativeRdpAppearance {
        &self.paint.colors
    }

    pub fn reduced_motion(&self) -> bool {
        self.paint.colors.reduced_motion
    }

    fn update_fonts(&mut self, dpi: u32) {
        if self.font_dpi == dpi {
            return;
        }
        unsafe {
            let font = |size, weight| {
                CreateFontW(
                    -scale_dip_value(size, dpi),
                    0,
                    0,
                    0,
                    weight,
                    0,
                    0,
                    0,
                    DEFAULT_CHARSET,
                    OUT_DEFAULT_PRECIS,
                    CLIP_DEFAULT_PRECIS,
                    CLEARTYPE_QUALITY,
                    DEFAULT_PITCH.0 as u32,
                    w!("Microsoft YaHei UI"),
                )
            };
            let fonts = [
                font(20, FW_SEMIBOLD.0 as i32),
                font(14, FW_NORMAL.0 as i32),
                font(12, FW_NORMAL.0 as i32),
            ];
            for (child, handle) in [
                (self.name, fonts[0]),
                (self.title, fonts[1]),
                (self.detail, fonts[2]),
                (self.retry, fonts[2]),
                (self.show_login, fonts[2]),
            ] {
                SendMessageW(
                    child,
                    WM_SETFONT,
                    Some(WPARAM(handle.0 as usize)),
                    Some(LPARAM(0)),
                );
            }
            self.release_fonts();
            self.fonts = fonts;
            self.font_dpi = dpi;
        }
    }

    fn release_fonts(&self) {
        for font in self.fonts {
            if !font.is_invalid() {
                unsafe {
                    let _ = DeleteObject(font.into());
                }
            }
        }
    }

    fn update_labels(&mut self, state: &ConnectionState) {
        self.elapsed = state.elapsed_seconds();
        unsafe {
            let _ = SetWindowTextW(
                self.title,
                PCWSTR(to_wide_null(&state.status_line()).as_ptr()),
            );
            if self.detail_text != state.detail() {
                self.detail_text = state.detail().to_owned();
                let _ = SetWindowTextW(
                    self.detail,
                    PCWSTR(to_wide_null(&self.detail_text).as_ptr()),
                );
            }
        }
    }

    pub fn update(&mut self, parent: HWND, state: &ConnectionState, active: bool, name: &str) {
        unsafe {
            if !active || !state.visible() {
                if (GetWindowLongPtrW(self.hwnd, GWL_STYLE) as u32 & WS_VISIBLE.0) != 0 {
                    let _ = ShowWindow(self.hwnd, SW_HIDE);
                }
                return;
            }
            let Some((x, y, width, height)) = super::rdp_content_rect_for_window(parent) else {
                return;
            };
            let dpi = window_dpi_for_window(parent);
            let dip = |v| scale_dip_value(v, dpi);
            let stopped = matches!(state.phase, Phase::Stopped(_));
            self.paint.waiting = state.waiting();
            self.update_fonts(dpi);
            let mid = width / 2;
            // Reserve the action row from the first frame so login never shifts the timer.
            let top = (height - dip(204)).max(0) / 2;
            let cy = top + dip(19);
            let cx = mid;
            self.paint.dots = RECT {
                left: cx - dip(30),
                right: cx + dip(30),
                top: cy - dip(6),
                bottom: cy + dip(6),
            };
            let inset = dip(20);
            let label_width = (width - inset * 2).max(1);
            let _ = MoveWindow(self.name, inset, top + dip(56), label_width, dip(32), false);
            let _ = MoveWindow(
                self.detail,
                inset,
                top + dip(125),
                label_width,
                dip(22),
                false,
            );
            let _ = MoveWindow(
                self.title,
                inset,
                top + dip(94),
                label_width,
                dip(24),
                false,
            );
            for (button, visible) in [
                (self.retry, stopped),
                (self.show_login, state.can_show_login()),
            ] {
                let _ = MoveWindow(
                    button,
                    mid - dip(70),
                    top + dip(166),
                    dip(140),
                    dip(32),
                    false,
                );
                let _ = ShowWindow(button, if visible { SW_SHOWNOACTIVATE } else { SW_HIDE });
            }
            let _ = SetWindowTextW(self.name, PCWSTR(to_wide_null(name).as_ptr()));
            self.update_labels(state);
            let _ = SetWindowPos(
                self.hwnd,
                Some(HWND_TOP),
                x,
                y,
                width,
                height,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
            let _ = RedrawWindow(
                Some(self.hwnd),
                None,
                None,
                RDW_INVALIDATE | RDW_ALLCHILDREN,
            );
        }
    }

    pub fn tick(&mut self, state: &ConnectionState) {
        if !state.waiting() || !state.visible() {
            return;
        }
        if self.elapsed != state.elapsed_seconds() {
            self.update_labels(state);
        }
        if !self.reduced_motion() {
            self.paint.frame = (self.paint.frame + 1) % 10;
            unsafe {
                let _ = InvalidateRect(Some(self.hwnd), Some(&self.paint.dots), false);
            }
        }
    }

    pub fn visible_action(&self) -> Option<HWND> {
        [self.show_login, self.retry]
            .into_iter()
            .find(|&button| unsafe { IsWindowVisible(button).as_bool() })
    }

    pub fn handle_keyboard(&self, message: &MSG) -> bool {
        self.visible_action().is_some() && unsafe { IsDialogMessageW(self.hwnd, message).as_bool() }
    }
}

impl Drop for FeedbackPanel {
    fn drop(&mut self) {
        unsafe {
            // WM_NCDESTROY also clears userdata when Windows destroys the parent first.
            if GetWindowLongPtrW(self.hwnd, GWLP_USERDATA)
                == self.paint.as_ref() as *const PaintState as isize
            {
                let _ = DestroyWindow(self.hwnd);
            }
            self.release_fonts();
        }
    }
}

// The moving dots indicate activity only. Their position never implies progress.
unsafe fn paint_connection(dc: HDC, state: &PaintState, dpi: u32) {
    let dip = |v| scale_dip_value(v, dpi);
    let cx = (state.dots.left + state.dots.right) / 2;
    let cy = (state.dots.top + state.dots.bottom) / 2;
    let accent = COLORREF(if state.waiting {
        state.colors.primary
    } else {
        state.colors.danger
    });
    let pen = CreatePen(PS_SOLID, dip(2), accent);
    let old_pen = SelectObject(dc, pen.into());
    let old_brush = SelectObject(dc, state.brush.into());
    let line = |x1, y1, x2, y2| {
        let _ = MoveToEx(dc, cx + dip(x1), cy + dip(y1), None);
        let _ = LineTo(dc, cx + dip(x2), cy + dip(y2));
    };
    let box_at = |x, y, w, h| {
        let _ = RoundRect(
            dc,
            cx + dip(x),
            cy + dip(y),
            cx + dip(x + w),
            cy + dip(y + h),
            dip(7),
            dip(7),
        );
    };
    box_at(-76, -15, 40, 27);
    line(-56, 12, -56, 19);
    line(-66, 19, -46, 19);
    for top in [-15, 3] {
        box_at(36, top, 40, 14);
        line(43, top + 7, 46, top + 7);
    }
    if state.waiting {
        SelectObject(dc, GetStockObject(NULL_PEN));
        let primary = CreateSolidBrush(accent);
        let secondary = CreateSolidBrush(COLORREF(state.colors.line));
        for index in 0..5 {
            let x = cx + dip((index - 2) * 11);
            let distance = state.frame.abs_diff(index as usize * 2 + 1);
            let hot = state.colors.reduced_motion || distance <= 1;
            let radius = dip(if !state.colors.reduced_motion && distance == 0 {
                3
            } else {
                2
            });
            let fill = if hot { primary } else { secondary };
            SelectObject(dc, fill.into());
            let _ = Ellipse(dc, x - radius, cy - radius, x + radius + 1, cy + radius + 1);
        }
        SelectObject(dc, old_brush);
        let _ = DeleteObject(primary.into());
        let _ = DeleteObject(secondary.into());
    } else {
        line(-5, -5, 5, 5);
        line(-5, 5, 5, -5);
    }
    SelectObject(dc, old_brush);
    SelectObject(dc, old_pen);
    let _ = DeleteObject(pen.into());
}

unsafe extern "system" fn wndproc(hwnd: HWND, message: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    unsafe {
        let state_ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut PaintState;
        if message == WM_NCDESTROY {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
        }
        if !state_ptr.is_null() {
            let state = &*state_ptr;
            if message == WM_COMMAND && wp.0 >> 16 == BN_CLICKED as usize {
                let command = match wp.0 & 0xffff {
                    RETRY_ID => RETRY_MESSAGE,
                    SHOW_LOGIN_ID => SHOW_LOGIN_MESSAGE,
                    _ => return DefWindowProcW(hwnd, message, wp, lp),
                };
                if let Ok(parent) = GetParent(hwnd) {
                    let _ = PostMessageW(Some(parent), command, WPARAM(0), LPARAM(hwnd.0 as isize));
                }
                return LRESULT(0);
            }
            if message == WM_CTLCOLORSTATIC {
                let dc = HDC(wp.0 as *mut _);
                let color = match GetDlgCtrlID(HWND(lp.0 as *mut _)) {
                    1 if !state.waiting => state.colors.danger,
                    2 => state.colors.muted,
                    _ => state.colors.text,
                };
                SetTextColor(dc, COLORREF(color));
                SetBkColor(dc, COLORREF(state.colors.panel));
                return LRESULT(state.brush.0 as isize);
            }
            if message == WM_DRAWITEM {
                let item = &*(lp.0 as *const DRAWITEMSTRUCT);
                let pressed = item.itemState.0 & ODS_SELECTED.0 != 0;
                let fill = CreateSolidBrush(COLORREF(if pressed {
                    state.colors.line
                } else {
                    state.colors.panel
                }));
                FillRect(item.hDC, &item.rcItem, fill);
                let _ = DeleteObject(fill.into());
                let dpi = window_dpi_for_window(hwnd);
                let focused = item.itemState.0 & ODS_FOCUS.0 != 0;
                let stroke = if focused { scale_dip_value(2, dpi) } else { 1 };
                let inset = stroke / 2;
                let pen = CreatePen(PS_SOLID, stroke, COLORREF(state.colors.primary));
                let old_pen = SelectObject(item.hDC, pen.into());
                let old_fill = SelectObject(item.hDC, GetStockObject(NULL_BRUSH));
                let radius = scale_dip_value(10, dpi);
                let _ = RoundRect(
                    item.hDC,
                    inset,
                    inset,
                    item.rcItem.right - inset,
                    item.rcItem.bottom - inset,
                    radius,
                    radius,
                );
                SelectObject(item.hDC, old_fill);
                SelectObject(item.hDC, old_pen);
                let _ = DeleteObject(pen.into());
                SetTextColor(item.hDC, COLORREF(state.colors.text));
                SetBkMode(item.hDC, TRANSPARENT);
                let font = SendMessageW(item.hwndItem, WM_GETFONT, None, None);
                let old_font = SelectObject(item.hDC, HGDIOBJ(font.0 as *mut _));
                let mut rect = item.rcItem;
                let caption = if item.CtlID as usize == SHOW_LOGIN_ID {
                    SHOW_LOGIN_LABEL
                } else {
                    RETRY_LABEL
                };
                let mut label = caption.encode_utf16().collect::<Vec<_>>();
                DrawTextW(
                    item.hDC,
                    &mut label,
                    &mut rect,
                    DT_CENTER | DT_VCENTER | DT_SINGLELINE,
                );
                SelectObject(item.hDC, old_font);
                return LRESULT(1);
            }
            if message == WM_ERASEBKGND {
                return LRESULT(1);
            }
            if message == WM_PAINT {
                let mut ps = PAINTSTRUCT::default();
                let dc = BeginPaint(hwnd, &mut ps);
                FillRect(dc, &ps.rcPaint, state.brush);
                paint_connection(dc, state, window_dpi_for_window(hwnd));
                let _ = EndPaint(hwnd, &ps);
                return LRESULT(0);
            }
        }
        DefWindowProcW(hwnd, message, wp, lp)
    }
}

#[cfg(test)]
mod tests {
    use super::super::connection_state::ConnectionEvent;
    use super::*;
    use std::time::{Duration, Instant};

    fn pump_messages() {
        unsafe {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    }

    #[test]
    #[ignore = "Creates a local native preview window; no remote connection"]
    fn native_feedback_visibility_retry_and_reduced_motion() {
        // Fixtures match the default light/dark global tokens; production receives resolved CSS values.
        let themes = [
            NativeRdpAppearance {
                chrome_fill: Some(0xf7f4f2),
                chrome_active: Some(0xefece9),
                panel: 0xffffff,
                text: 0x2a2420,
                muted: 0x786b62,
                line: 0xe7e1dd,
                primary: 0xc67423,
                danger: 0x2626dc,
                reduced_motion: false,
            },
            NativeRdpAppearance {
                chrome_fill: Some(0x222220),
                chrome_active: Some(0x343434),
                panel: 0x211b17,
                text: 0xeee9e6,
                muted: 0xb9ada4,
                line: 0x39302a,
                primary: 0xffb773,
                danger: 0x9b8fff,
                reduced_motion: true,
            },
        ];
        unsafe {
            let parent = CreateWindowExW(
                WS_EX_APPWINDOW,
                w!("STATIC"),
                w!("mXterm RDP feedback check"),
                WS_OVERLAPPEDWINDOW | WS_VISIBLE | WS_CLIPCHILDREN,
                120,
                120,
                800,
                560,
                None,
                None,
                Some(GetModuleHandleW(None).unwrap().into()),
                None,
            )
            .unwrap();
            struct Window(HWND);
            impl Drop for Window {
                fn drop(&mut self) {
                    unsafe {
                        let _ = DestroyWindow(self.0);
                    }
                }
            }
            let _window = Window(parent);
            for theme in themes {
                let reduced = theme.reduced_motion;
                let mut panel = FeedbackPanel::new(parent, None).unwrap();
                panel.set_colors(&theme);
                assert_eq!(panel.colors(), &theme);
                let mut state = ConnectionState::new();
                let mut title_bounds = None;
                for event in [
                    ConnectionEvent::Connecting,
                    ConnectionEvent::Connected,
                    ConnectionEvent::Reconnecting,
                    ConnectionEvent::Disconnected {
                        reason: 3,
                        extended: Some(7),
                    },
                ] {
                    state.apply(event);
                    panel.update(parent, &state, true, "Demo & Desktop");
                    pump_messages();
                    assert!(IsWindowVisible(panel.hwnd).as_bool());
                    assert_eq!(GetParent(panel.hwnd).unwrap(), parent);
                    let mut bounds = RECT::default();
                    GetClientRect(panel.hwnd, &mut bounds).unwrap();
                    let (_, _, w, h) = super::super::rdp_content_rect_for_window(parent).unwrap();
                    assert_eq!(bounds.right, w);
                    assert_eq!(bounds.bottom, h);
                    assert!(IsWindowVisible(panel.name).as_bool());
                    let mut title = RECT::default();
                    GetWindowRect(panel.title, &mut title).unwrap();
                    assert_eq!(*title_bounds.get_or_insert(title), title);
                    assert_eq!(
                        IsWindowVisible(panel.show_login).as_bool(),
                        state.can_show_login()
                    );
                    if state.can_show_login() {
                        assert_eq!(panel.visible_action(), Some(panel.show_login));
                        SendMessageW(panel.show_login, BM_CLICK, None, None);
                        let mut msg = MSG::default();
                        assert!(PeekMessageW(
                            &mut msg,
                            Some(parent),
                            SHOW_LOGIN_MESSAGE,
                            SHOW_LOGIN_MESSAGE,
                            PM_REMOVE
                        )
                        .as_bool());
                        assert_eq!(msg.lParam.0, panel.hwnd.0 as isize);
                    }
                    let frame = panel.paint.frame;
                    panel.tick(&state);
                    if reduced || !state.waiting() {
                        assert_eq!(panel.paint.frame, frame, "static feedback must not animate");
                    } else {
                        assert_ne!(panel.paint.frame, frame, "waiting indicator must advance");
                    }
                    // Optional visual acceptance uses the screenshot skill's helper, outside normal test runs.
                    if let Ok(script) = std::env::var("MX_RDP_FEEDBACK_SCREENSHOT_SCRIPT") {
                        let _ = SetWindowPos(
                            parent,
                            Some(HWND_TOPMOST),
                            0,
                            0,
                            0,
                            0,
                            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                        );
                        let until = Instant::now() + Duration::from_millis(250);
                        while Instant::now() < until {
                            pump_messages();
                            std::thread::sleep(Duration::from_millis(10));
                        }
                        let mut capture = std::process::Command::new("powershell")
                            .args([
                                "-NoProfile",
                                "-ExecutionPolicy",
                                "Bypass",
                                "-File",
                                &script,
                                "-Mode",
                                "temp",
                                "-WindowHandle",
                                &(panel.hwnd.0 as usize).to_string(),
                            ])
                            .stdout(std::process::Stdio::piped())
                            .stderr(std::process::Stdio::piped())
                            .spawn()
                            .unwrap();
                        let deadline = Instant::now() + Duration::from_secs(15);
                        while capture.try_wait().unwrap().is_none() {
                            if Instant::now() >= deadline {
                                let _ = capture.kill();
                                panic!("Native feedback capture timed out");
                            }
                            pump_messages();
                            std::thread::sleep(Duration::from_millis(10));
                        }
                        let output = capture.wait_with_output().unwrap();
                        assert!(
                            output.status.success(),
                            "{}",
                            String::from_utf8_lossy(&output.stderr)
                        );
                        eprintln!(
                            "feedback capture reduced={reduced} {:?}: {}",
                            state.phase,
                            String::from_utf8_lossy(&output.stdout)
                        );
                    }
                }
                assert!(IsWindowVisible(panel.retry).as_bool());
                SendMessageW(panel.retry, BM_CLICK, None, None);
                let mut msg = MSG::default();
                assert!(PeekMessageW(
                    &mut msg,
                    Some(parent),
                    RETRY_MESSAGE,
                    RETRY_MESSAGE,
                    PM_REMOVE
                )
                .as_bool());
                assert_eq!(msg.lParam.0, panel.hwnd.0 as isize);
                state = ConnectionState::new();
                panel.update(parent, &state, false, "Demo & Desktop");
                assert!(!IsWindowVisible(panel.hwnd).as_bool());
                state.apply(ConnectionEvent::Dialog(true));
                panel.update(parent, &state, true, "Demo & Desktop");
                assert!(!IsWindowVisible(panel.hwnd).as_bool());
                state.apply(ConnectionEvent::Dialog(false));
                panel.update(parent, &state, true, "Demo & Desktop");
                assert!(IsWindowVisible(panel.hwnd).as_bool());
                state.apply(ConnectionEvent::Connected);
                state.show_login();
                panel.update(parent, &state, true, "Demo & Desktop");
                assert!(!IsWindowVisible(panel.hwnd).as_bool());
                assert!(panel.visible_action().is_none());
                state.apply(ConnectionEvent::LoginComplete);
                panel.update(parent, &state, true, "Demo & Desktop");
                assert!(!IsWindowVisible(panel.hwnd).as_bool());
            }
        }
    }
}
