//! The native host is outside the webview. Use a Windows menu for dismissal,
//! keyboard navigation and scrolling, with the same appearance as the active tab.
use super::{
    rect_from_points, scale_dip_value, to_wide_null, NativeRdpAppearance, MX_RDP_CHROME_HEIGHT_DIP,
    MX_RDP_TAB_HEIGHT_DIP,
};
use windows::core::{Result, PWSTR};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, POINT, RECT};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::UI::Controls::{DRAWITEMSTRUCT, MEASUREITEMSTRUCT, ODS_SELECTED, ODT_MENU};
use windows::Win32::UI::WindowsAndMessaging::*;

pub(super) const READY: u32 = WM_APP + 47;

pub(super) struct Layout {
    pub first: usize,
    visible: usize,
    left: i32,
    step: i32,
    gap: i32,
    pub add: RECT,
}

impl Layout {
    pub fn tabs(&self) -> impl DoubleEndedIterator<Item = (usize, RECT)> + '_ {
        (0..self.visible).map(|offset| {
            let left = self.left + offset as i32 * self.step;
            (
                self.first + offset,
                rect_from_points(
                    left,
                    self.add.top,
                    left + self.step - self.gap,
                    self.add.bottom,
                ),
            )
        })
    }
}

pub(super) fn window_button_width(dpi: u32) -> i32 {
    scale_dip_value(46, dpi).max(36)
}

pub(super) fn latency_rect(width: i32, dpi: u32) -> RECT {
    let dip = |v| scale_dip_value(v, dpi);
    let controls = width - 3 * window_button_width(dpi);
    rect_from_points(
        controls - dip(100),
        0,
        controls - dip(1),
        dip(MX_RDP_CHROME_HEIGHT_DIP),
    )
}

pub(super) fn layout(
    width: i32,
    dpi: u32,
    count: usize,
    active: usize,
    previous_first: usize,
) -> Layout {
    let dip = |v| scale_dip_value(v, dpi);
    let gap = dip(4);
    let height = dip(MX_RDP_TAB_HEIGHT_DIP);
    let top = (dip(MX_RDP_CHROME_HEIGHT_DIP) - height) / 2;
    let left = dip(14);
    let add_width = dip(30);
    let latency = latency_rect(width, dpi);
    let available = latency.left - dip(8) - left - add_width;
    let visible = count.min((available.max(0) / (dip(112) + gap)) as usize);
    let step = (available / visible.max(1) as i32).min(dip(160) + gap);
    // Keep visible targets still. Slide only enough to reveal an offscreen selection.
    let first = previous_first
        .min(active)
        .max((active + 1).saturating_sub(visible))
        .min(count - visible);
    let add_left = left + visible as i32 * step;
    Layout {
        first,
        visible,
        left,
        step,
        gap,
        add: rect_from_points(add_left, top, add_left + add_width, top + height),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum DesktopIcon {
    Rdp,
    Uulan,
}

pub(super) struct Entry {
    pub id: Option<String>,
    pub label: String,
    pub open: bool,
    pub icon: Option<DesktopIcon>,
}
impl Entry {
    pub fn notice(text: &str) -> Self {
        Self {
            id: None,
            label: text.into(),
            open: false,
            icon: None,
        }
    }
}

pub(super) fn mark_open<'a>(
    entries: &mut Vec<Entry>,
    sessions: impl Iterator<Item = (&'a str, (&'a str, DesktopIcon))>,
) {
    // A running tab can outlive a deleted or edited profile. It is still switchable.
    let mut open = sessions.collect::<std::collections::HashMap<_, _>>();
    for entry in entries.iter_mut() {
        let session = entry.id.as_deref().and_then(|id| open.remove(id));
        entry.open = session.is_some();
        if let Some((title, icon)) = session {
            if entry.icon != Some(icon) {
                // Selecting this row activates the live client, even after a protocol edit.
                entry.label = title.into();
                entry.icon = Some(icon);
            }
        }
    }
    entries.extend(open.into_iter().map(|(id, (title, icon))| Entry {
        id: Some(id.into()),
        label: title.into(),
        open: true,
        icon: Some(icon),
    }));
    entries.sort_by_cached_key(|entry| (!entry.open, entry.label.to_lowercase()));
    if entries.is_empty() {
        entries.push(Entry::notice("暂无可在此窗口打开的远程桌面连接"));
    }
}

const LABEL_WIDTH_DIP: i32 = 276;
const ICON_COLUMN_DIP: i32 = 24;

unsafe fn draw_desktop_icon(dc: HDC, rect: RECT, dpi: u32, icon: DesktopIcon, color: COLORREF) {
    let dip = |v| scale_dip_value(v, dpi);
    let left = rect.left;
    let top = (rect.top + rect.bottom - dip(16)) / 2;
    let x = |v| left + dip(v);
    let y = |v| top + dip(v);
    match icon {
        DesktopIcon::Rdp => {
            let brush = CreateSolidBrush(color);
            for col in [1, 9] {
                for row in [1, 9] {
                    let tile = rect_from_points(x(col), y(row), x(col + 6), y(row + 6));
                    FillRect(dc, &tile, brush);
                }
            }
            let _ = DeleteObject(brush.into());
        }
        DesktopIcon::Uulan => {
            let pen = CreatePen(PS_SOLID, dip(1), color);
            let old_pen = SelectObject(dc, pen.into());
            let old_brush = SelectObject(dc, GetStockObject(NULL_BRUSH));
            let _ = RoundRect(dc, x(1), y(2), x(15) + 1, y(11) + 1, dip(3), dip(3));
            let _ = MoveToEx(dc, x(8), y(11), None);
            let _ = LineTo(dc, x(8), y(14));
            let _ = MoveToEx(dc, x(5), y(14), None);
            let _ = LineTo(dc, x(11) + 1, y(14));
            let _ = MoveToEx(dc, x(6), y(4), None);
            let _ = LineTo(dc, x(10), (y(4) + y(9)) / 2);
            let _ = LineTo(dc, x(6), y(9));
            let _ = LineTo(dc, x(6), y(4));
            SelectObject(dc, old_brush);
            SelectObject(dc, old_pen);
            let _ = DeleteObject(pen.into());
        }
    }
}

pub(super) struct Row {
    pub entry: Entry,
    pub children: Vec<Row>,
    pub checked: bool,
}

pub(super) struct Menu {
    pub handle: HMENU,
    submenus: Vec<HMENU>,
    checked: Vec<bool>,
    commands: bool,
    entries: Vec<Entry>,
    colors: NativeRdpAppearance,
    background: HBRUSH,
    dpi: u32,
}

impl Menu {
    pub fn new(entries: Vec<Entry>, colors: NativeRdpAppearance, dpi: u32) -> Result<Self> {
        let mut menu = Self::tree(
            entries
                .into_iter()
                .map(|entry| Row {
                    entry,
                    children: vec![],
                    checked: false,
                })
                .collect(),
            colors,
            dpi,
        )?;
        menu.commands = false;
        Ok(menu)
    }

    pub fn tree(rows: Vec<Row>, colors: NativeRdpAppearance, dpi: u32) -> Result<Self> {
        unsafe {
            let mut menu = Self {
                handle: CreatePopupMenu()?,
                entries: vec![],
                submenus: vec![],
                checked: vec![],
                commands: true,
                background: CreateSolidBrush(COLORREF(colors.panel)),
                colors,
                dpi,
            };
            menu.populate(menu.handle, rows)?;
            Ok(menu)
        }
    }

    unsafe fn populate(&mut self, handle: HMENU, rows: Vec<Row>) -> Result<()> {
        SetMenuInfo(
            handle,
            &MENUINFO {
                cbSize: std::mem::size_of::<MENUINFO>() as u32,
                fMask: MIM_BACKGROUND | MIM_STYLE | MIM_MAXHEIGHT,
                hbrBack: self.background,
                dwStyle: MNS_NOCHECK,
                cyMax: scale_dip_value(384, self.dpi) as u32,
                ..Default::default()
            },
        )?;
        for (
            index,
            Row {
                entry,
                children,
                checked,
            },
        ) in rows.into_iter().enumerate()
        {
            let status = if entry.open { " 已打开" } else { "" };
            let mut name = to_wide_null(&format!("{}{status}", entry.label.replace('&', "&&")));
            let mut item = MENUITEMINFOW {
                cbSize: std::mem::size_of::<MENUITEMINFOW>() as u32,
                fMask: MIIM_STRING | MIIM_FTYPE | MIIM_ID | MIIM_STATE | MIIM_DATA,
                dwItemData: self.entries.len(),
                fType: MFT_OWNERDRAW,
                wID: self.entries.len() as u32 + 1,
                fState: if entry.id.is_none() {
                    MFS_DISABLED
                } else {
                    MFS_ENABLED
                },
                dwTypeData: PWSTR(name.as_mut_ptr()),
                ..Default::default()
            };
            if checked {
                item.fState |= MFS_CHECKED;
            }
            if !children.is_empty() {
                item.fMask |= MIIM_SUBMENU;
                item.hSubMenu = CreatePopupMenu()?;
            }
            if let Err(e) = InsertMenuItemW(handle, index as u32, true, &item) {
                if !children.is_empty() {
                    let _ = DestroyMenu(item.hSubMenu);
                }
                return Err(e);
            }
            self.entries.push(entry);
            self.checked.push(checked);
            if !children.is_empty() {
                // Once attached, the parent menu owns the submenu.
                self.submenus.push(item.hSubMenu);
                self.populate(item.hSubMenu, children)?;
            }
        }
        Ok(())
    }

    pub fn width_dip(&self) -> i32 {
        LABEL_WIDTH_DIP + if self.commands { 0 } else { ICON_COLUMN_DIP }
    }

    pub fn selection(&self, command: u32) -> Option<&str> {
        self.entries
            .get(command.checked_sub(1)? as usize)?
            .id
            .as_deref()
    }

    pub unsafe fn handle_draw(&self, message: u32, lp: LPARAM) -> bool {
        if lp.0 == 0 {
            return false;
        }
        let dip = |v| scale_dip_value(v, self.dpi);
        if message == WM_MEASUREITEM {
            let item = &mut *(lp.0 as *mut MEASUREITEMSTRUCT);
            if item.CtlType != ODT_MENU {
                return false;
            }
            item.itemHeight = dip(32) as u32;
            item.itemWidth = dip(self.width_dip()) as u32;
            return true;
        }
        if message != WM_DRAWITEM {
            return false;
        }
        let item = &*(lp.0 as *const DRAWITEMSTRUCT);
        if item.CtlType != ODT_MENU
            || (item.hwndItem.0 != self.handle.0
                && !self.submenus.iter().any(|m| m.0 == item.hwndItem.0))
        {
            return false;
        }
        // Windows may report a submenu handle rather than a command ID for its parent row.
        let Some(entry) = self.entries.get(item.itemData) else {
            return false;
        };
        let dc = item.hDC;
        let selected = item.itemState.0 & ODS_SELECTED.0 != 0 && entry.id.is_some();
        let fill = if selected {
            self.colors.line
        } else {
            self.colors.panel
        };
        let brush = CreateSolidBrush(COLORREF(fill));
        FillRect(dc, &item.rcItem, brush);
        let _ = DeleteObject(brush.into());
        let mut rect = item.rcItem;
        rect.left += dip(12);
        rect.right -= dip(12);
        let old_mode = SetBkMode(dc, TRANSPARENT);
        let old_color = SetTextColor(dc, COLORREF(self.colors.muted));
        let flags = DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX;
        let mut font = HFONT::default();
        let mut old_font = HGDIOBJ::default();
        if self.commands {
            font = CreateFontW(
                -dip(13),
                0,
                0,
                0,
                FW_NORMAL.0 as i32,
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
            old_font = SelectObject(dc, font.into());
            if self.checked[item.itemData] {
                let x = rect.left;
                let y = (rect.top + rect.bottom) / 2;
                let pen = CreatePen(PS_SOLID, dip(2), COLORREF(self.colors.primary));
                let old = SelectObject(dc, pen.into());
                let _ = MoveToEx(dc, x, y, None);
                let _ = LineTo(dc, x + dip(4), y + dip(4));
                let _ = LineTo(dc, x + dip(11), y - dip(4));
                SelectObject(dc, old);
                let _ = DeleteObject(pen.into());
            }
            rect.left += dip(21);
        } else if let Some(icon) = entry.icon {
            draw_desktop_icon(dc, rect, self.dpi, icon, COLORREF(self.colors.primary));
            rect.left += dip(ICON_COLUMN_DIP);
        }
        if entry.open {
            let mut status = "已打开".encode_utf16().collect::<Vec<_>>();
            if selected {
                SetTextColor(dc, COLORREF(self.colors.text));
            }
            DrawTextW(dc, &mut status, &mut rect, flags | DT_RIGHT);
            rect.right -= dip(60);
        }
        if entry.id.is_some() {
            SetTextColor(dc, COLORREF(self.colors.text));
        }
        let mut label = entry.label.encode_utf16().collect::<Vec<_>>();
        DrawTextW(dc, &mut label, &mut rect, flags | DT_END_ELLIPSIS);
        if self.commands {
            SelectObject(dc, old_font);
            let _ = DeleteObject(font.into());
        }
        SetTextColor(dc, old_color);
        SetBkMode(dc, BACKGROUND_MODE(old_mode as u32));
        true
    }
}

impl Drop for Menu {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyMenu(self.handle);
            let _ = DeleteObject(self.background.into());
        }
    }
}

pub(super) fn track(hwnd: HWND, handle: HMENU, anchor: RECT, width_dip: i32) -> u32 {
    unsafe {
        let Some((width, _)) = super::client_size_for_window(hwnd) else {
            return 0;
        };
        // Leave space for the system menu frame and its scroll controls.
        let right_limit =
            width - scale_dip_value(width_dip + 32, super::window_dpi_for_window(hwnd));
        let mut point = POINT {
            x: anchor.left.min(right_limit).max(0),
            y: super::rdp_chrome_height_for_window(hwnd).max(anchor.bottom),
        };
        if !ClientToScreen(hwnd, &mut point).as_bool() {
            return 0;
        }
        TrackPopupMenu(
            handle,
            TPM_RETURNCMD | TPM_NONOTIFY | TPM_LEFTALIGN,
            point.x,
            point.y,
            None,
            hwnd,
            None,
        )
        .0 as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn visible_selections_keep_their_positions_and_overflow_moves_minimally() {
        let initial = layout(640, 96, 9, 8, 0);
        assert_eq!(initial.first, 6);
        let switched = layout(640, 96, 9, 6, initial.first);
        assert!(initial.tabs().eq(switched.tabs()));
        assert_eq!(layout(640, 96, 9, 5, 6).first, 5);
        assert_eq!(layout(640, 96, 9, 8, 5).first, 6);
        assert_eq!(layout(640, 96, 8, 7, 6).first, 5);
        assert_eq!(layout(1600, 96, 9, 7, 6).first, 0);
        assert_eq!(layout(0, 96, 0, 0, 0).tabs().count(), 0);
    }

    #[test]
    fn active_tab_add_button_and_latency_fit_at_each_scale() {
        for dpi in [96, 120, 144, 192] {
            for width in [640, 960, 1920] {
                let width = scale_dip_value(width, dpi);
                for count in [1, 2, 4, 16, 60] {
                    for active in 0..count {
                        let bar = layout(width, dpi, count, active, count / 2);
                        assert!(bar.tabs().any(|(index, _)| index == active));
                        let last = bar.tabs().next_back().unwrap().1;
                        assert!(last.right < bar.add.left);
                        assert_eq!(bar.add.top, last.top);
                        let latency = latency_rect(width, dpi);
                        assert!(bar.add.right < latency.left);
                        assert!(latency.right < width - 3 * window_button_width(dpi));
                        assert!(bar.tabs().all(|(i, rect)| i < count
                            && rect.right - rect.left >= scale_dip_value(112, dpi)));
                    }
                }
            }
        }
    }

    #[test]
    fn menu_uses_ids_even_with_duplicate_names_and_deleted_profiles() {
        let mut rows = vec![
            Entry {
                id: Some("a".into()),
                label: "Demo & B".into(),
                open: false,
                icon: Some(DesktopIcon::Rdp),
            },
            Entry {
                id: Some("b".into()),
                label: "Demo & B".into(),
                open: false,
                icon: Some(DesktopIcon::Rdp),
            },
        ];
        mark_open(
            &mut rows,
            [
                ("b", ("Demo & B", DesktopIcon::Uulan)),
                ("c", ("Other", DesktopIcon::Uulan)),
            ]
            .into_iter(),
        );
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].id.as_deref(), Some("b"));
        assert!(rows[0].open && rows[1].open && !rows[2].open);
        assert_eq!(rows[1].id.as_deref(), Some("c"));
        assert_eq!(rows[0].icon, Some(DesktopIcon::Uulan));
        assert_eq!(rows[1].icon, Some(DesktopIcon::Uulan));
        assert_eq!(rows[2].icon, Some(DesktopIcon::Rdp));
        let mut empty = vec![];
        mark_open(&mut empty, std::iter::empty());
        assert!(empty[0].id.is_none());
        assert!(empty[0].icon.is_none());
    }
}
