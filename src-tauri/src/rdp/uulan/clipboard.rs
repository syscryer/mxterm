//! No clipboard watcher: read only for a paste gesture on the foreground surface.
use super::*;
use clipboard_win::{formats::CF_UNICODETEXT, raw, Clipboard};

pub(super) fn focused(child: HWND) -> bool {
    unsafe {
        GetFocus() == child
            && IsWindowVisible(child).as_bool()
            && GetParent(child).is_ok_and(|p| p == GetForegroundWindow() && !IsIconic(p).as_bool())
    }
}

fn open(child: HWND) -> Result<Clipboard, &'static str> {
    for _ in 0..5 {
        if !focused(child) {
            return Err("窗口已失去焦点");
        }
        if let Ok(lock) = Clipboard::new_for(child.0.cast()) {
            return Ok(lock);
        }
        std::thread::sleep(Duration::from_millis(4));
    }
    Err("剪贴板被占用，请重试")
}

fn read_text(_guard: Clipboard) -> Result<Option<String>, &'static str> {
    let mut bytes = vec![];
    if !raw::is_format_avail(CF_UNICODETEXT) {
        // Preserve native paste of non-text data already on the host.
        return Ok(None);
    }
    if raw::size(CF_UNICODETEXT).is_some_and(|n| n.get() > 4 << 20) {
        return Err("剪贴板文本超出传输上限");
    }
    raw::get_string(&mut bytes).map_err(|_| "读取剪贴板失败")?;
    let text = String::from_utf8(bytes).map_err(|_| "剪贴板文本编码错误")?;
    Ok(Some(text.replace("\r\n", "\n")))
}

pub(super) enum Paste {
    Text,
    Media,
    Local,
}

pub(super) fn paste(
    child: HWND,
    viewer: &RefCell<Viewer>,
    code: u16,
) -> Result<Paste, &'static str> {
    if !focused(child) {
        return Err("窗口已失去焦点");
    }
    if let Some(media) = mxterm_uulan_viewer::local_paste(child.0 as isize)? {
        if !focused(child) {
            return Err("窗口已失去焦点");
        }
        return viewer
            .borrow_mut()
            .paste_media(code, media)
            .map(|_| Paste::Media);
    }
    let Some(text) = read_text(open(child)?)? else {
        return Ok(Paste::Local);
    };
    if !focused(child) {
        return Err("窗口已失去焦点");
    }
    if !text.is_empty() && !viewer.borrow().paste_text(code, &text) {
        return Err("文本过长或剪贴板同步不可用");
    }
    Ok(if text.is_empty() {
        Paste::Local
    } else {
        Paste::Text
    })
}

pub(super) fn copy(child: HWND, text: &str) -> Result<(), &'static str> {
    write_text(open(child)?, text)
}

fn write_text(_guard: Clipboard, text: &str) -> Result<(), &'static str> {
    let windows_text = text.replace("\r\n", "\n").replace('\n', "\r\n");
    raw::set_string(&windows_text).map_err(|_| "写入剪贴板失败")
}
