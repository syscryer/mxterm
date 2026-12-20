use windows::core::Result;
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::{RedrawWindow, RDW_ALLCHILDREN, RDW_NOERASE, RDW_UPDATENOW};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetActiveWindow, GetFocus, SetFocus};
use windows::Win32::UI::WindowsAndMessaging::{
    IsChild, IsIconic, SetWindowPos, ShowWindow, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE,
};

pub(super) fn focus(host: HWND, target: HWND) {
    unsafe {
        if GetActiveWindow() != host || IsIconic(host).as_bool() {
            return;
        }
        let current = GetFocus();
        if current != target && !IsChild(target, current).as_bool() {
            let _ = SetFocus(Some(target));
        }
    }
}

pub(super) fn resize(host: HWND, target: HWND) -> Result<()> {
    let (x, y, w, h) =
        super::rdp_content_rect_for_window(host).ok_or_else(windows::core::Error::from_win32)?;
    unsafe { SetWindowPos(target, None, x, y, w, h, SWP_NOACTIVATE | SWP_NOZORDER) }
}

/// Both controls clip siblings. Cover the old desktop and service pending paints
/// before hiding it, independent of tab order. Keep background controls hidden
/// so a late logon cannot take keyboard input from the selected desktop.
pub(super) fn present(host: HWND, target: HWND, previous: HWND) -> Result<()> {
    unsafe {
        let mut flags = SWP_NOACTIVATE | SWP_SHOWWINDOW;
        let (x, y, w, h) = if IsIconic(host).as_bool() {
            // The normal client rect will arrive via WM_SIZE on restore.
            flags |= SWP_NOMOVE | SWP_NOSIZE;
            (0, 0, 0, 0)
        } else {
            super::rdp_content_rect_for_window(host).ok_or_else(windows::core::Error::from_win32)?
        };
        SetWindowPos(target, Some(HWND_TOP), x, y, w, h, flags)?;
        if target != previous {
            let _ = RedrawWindow(
                Some(target),
                None,
                None,
                RDW_UPDATENOW | RDW_ALLCHILDREN | RDW_NOERASE,
            );
            let _ = ShowWindow(previous, SW_HIDE);
        }
        focus(host, target);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    use windows::core::w;
    use windows::Win32::Foundation::{LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::*;

    thread_local! {
        static COVERED: Cell<usize> = const { Cell::new(0) };
    }

    unsafe extern "system" fn on_hide(
        hwnd: HWND,
        msg: u32,
        wp: WPARAM,
        lp: LPARAM,
        _: usize,
        peer: usize,
    ) -> LRESULT {
        let other = HWND(peer as *mut _);
        if msg == WM_SHOWWINDOW
            && wp.0 == 0
            && IsWindowVisible(other).as_bool()
            && GetTopWindow(GetParent(hwnd).ok()).ok() == Some(other)
        {
            COVERED.with(|count| count.set(count.get() + 1));
        }
        DefSubclassProc(hwnd, msg, wp, lp)
    }

    #[test]
    #[ignore = "Creates two local MSTSC controls without connecting"]
    fn switch_covers_previous_desktop_before_hiding_in_both_directions() {
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
            struct Apartment;
            impl Drop for Apartment {
                fn drop(&mut self) {
                    unsafe { CoUninitialize() };
                }
            }
            let _apartment = Apartment;
            let atl = super::super::load_atl_host().unwrap();
            assert!((atl.init)().as_bool());
            let host = CreateWindowExW(
                WS_EX_APPWINDOW,
                w!("STATIC"),
                w!("RDP tab switch test"),
                WS_OVERLAPPEDWINDOW | WS_VISIBLE | WS_CLIPCHILDREN,
                100,
                100,
                1080,
                720,
                None,
                None,
                None,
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
            let _window = Window(host);
            let create = || {
                CreateWindowExW(
                    Default::default(),
                    w!("AtlAxWin"),
                    w!("{8B918B82-7985-4C24-89DF-C33AD2BBFBCD}"),
                    WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                    0,
                    0,
                    720,
                    480,
                    Some(host),
                    None,
                    None,
                    None,
                )
                .unwrap()
            };
            let a = create();
            let b = create();
            present(host, a, a).unwrap();
            for (child, peer) in [(a, b), (b, a)] {
                assert!(SetWindowSubclass(child, Some(on_hide), 1, peer.0 as usize).as_bool());
            }
            COVERED.with(|count| count.set(0));
            for width in [1080, 640] {
                SetWindowPos(host, None, 0, 0, width, 520, SWP_NOZORDER | SWP_NOMOVE).unwrap();
                resize(host, a).unwrap();
                for _ in 0..25 {
                    for (target, previous) in [(b, a), (a, b)] {
                        present(host, target, previous).unwrap();
                        assert!(IsWindowVisible(target).as_bool());
                        assert!(!IsWindowVisible(previous).as_bool());
                        assert_eq!(GetTopWindow(Some(host)).unwrap(), target);
                        let mut rect = RECT::default();
                        GetClientRect(target, &mut rect).unwrap();
                        assert_eq!(
                            (rect.right, rect.bottom),
                            super::super::rdp_content_size_for_window(host).unwrap()
                        );
                        if GetActiveWindow() == host {
                            let focus = GetFocus();
                            assert!(focus == target || IsChild(target, focus).as_bool());
                        }
                    }
                }
            }
            COVERED.with(|count| assert_eq!(count.get(), 100));
            let _ = ShowWindow(host, SW_MINIMIZE);
            present(host, b, a).unwrap();
            let _ = ShowWindow(host, SW_RESTORE);
            resize(host, b).unwrap();
            assert!(IsWindowVisible(b).as_bool());
            assert!(!IsWindowVisible(a).as_bool());
        }
    }
}
