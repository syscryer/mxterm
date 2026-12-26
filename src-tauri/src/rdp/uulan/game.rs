//! Only the focused video child owns the mouse registration and confinement.
use super::*;
use std::sync::Mutex;
use windows::Win32::{Foundation::RECT, UI::Input::*};

// Raw input registrations are process-wide. Restore a pre-existing mouse
// target (e.g. the webview event loop) when the game tab lets go.
struct Capture {
    id: isize,
    rect: RECT,
    previous: Option<(isize, u32)>,
}
static OWNER: Mutex<Option<Capture>> = Mutex::new(None);
const DEVICE_SIZE: u32 = std::mem::size_of::<RAWINPUTDEVICE>() as u32;

unsafe fn current() -> Result<Option<(isize, u32)>, ()> {
    let mut count = 0;
    if GetRegisteredRawInputDevices(None, &mut count, DEVICE_SIZE) == u32::MAX {
        return Err(());
    }
    if count == 0 {
        return Ok(None);
    }
    let mut devices = vec![RAWINPUTDEVICE::default(); count as usize];
    if GetRegisteredRawInputDevices(Some(devices.as_mut_ptr()), &mut count, DEVICE_SIZE) == u32::MAX
    {
        return Err(());
    }
    Ok(devices
        .iter()
        .find(|d| d.usUsagePage == 1 && d.usUsage == 2)
        .map(|d| (d.hwndTarget.0 as isize, d.dwFlags.0)))
}
unsafe fn register(target: Option<(isize, u32)>) -> bool {
    let (id, flags) = target.unwrap_or((0, RIDEV_REMOVE.0));
    let device = RAWINPUTDEVICE {
        usUsagePage: 1,
        usUsage: 2,
        dwFlags: RAWINPUTDEVICE_FLAGS(flags),
        hwndTarget: HWND(id as *mut _),
    };
    RegisterRawInputDevices(&[device], DEVICE_SIZE).is_ok()
}
pub(super) fn owner() -> Option<HWND> {
    OWNER
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .map(|o| HWND(o.id as *mut _))
}

pub fn lock(child: HWND) -> bool {
    unsafe {
        let mut rect = RECT::default();
        if GetWindowRect(child, &mut rect).is_err()
            || rect.right <= rect.left
            || rect.bottom <= rect.top
        {
            return false;
        }
        let mut owner = OWNER.lock().unwrap_or_else(|e| e.into_inner());
        let id = child.0 as isize;
        if owner.as_ref().is_some_and(|o| o.id == id && o.rect == rect) {
            return true;
        }
        let previous = if let Some(o) = owner.as_ref() {
            o.previous
        } else {
            let Ok(old) = current() else { return false };
            old
        };
        if !register(Some((id, 0))) {
            return false;
        }
        if ClipCursor(Some(&rect)).is_err() {
            register(previous);
            return false;
        }
        *owner = Some(Capture { id, rect, previous });
        SetCursor(None);
        true
    }
}
pub fn unlock(child: HWND) {
    let mut owner = OWNER.lock().unwrap_or_else(|e| e.into_inner());
    if owner.as_ref().is_some_and(|o| o.id == child.0 as isize) {
        let o = owner.take().unwrap();
        unsafe {
            let _ = ClipCursor(None);
            if current().is_ok_and(|registered| registered != Some((o.id, 0))) {
                return;
            }
            if !register(o.previous) {
                eprintln!("[uulan] Could not restore mouse registration");
                register(None);
            }
        }
    }
}
pub unsafe fn motion(l: LPARAM, v: &Viewer) {
    let mut raw = RAWINPUT::default();
    let mut size = std::mem::size_of::<RAWINPUT>() as u32;
    let count = GetRawInputData(
        HRAWINPUT(l.0 as *mut _),
        RID_INPUT,
        Some((&mut raw as *mut RAWINPUT).cast()),
        &mut size,
        std::mem::size_of::<RAWINPUTHEADER>() as u32,
    );
    if count != u32::MAX && raw.header.dwType == RIM_TYPEMOUSE.0 {
        let mouse = raw.data.mouse;
        if (mouse.lLastX != 0 || mouse.lLastY != 0) && mouse.usFlags.0 & MOUSE_MOVE_ABSOLUTE.0 == 0
        {
            v.relative(mouse.lLastX, mouse.lLastY)
        }
    }
}
