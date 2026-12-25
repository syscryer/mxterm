// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(windows)]
    if std::env::args_os().nth(1).as_deref()
        == Some(std::ffi::OsStr::new(mxterm_uulan_host::WORKER))
    {
        mxterm_uulan_host::run();
        return;
    }
    // GTK and Tao's device event thread both use Xlib. Older libX11 builds
    // require the application to enable locking before the first Xlib call.
    #[cfg(target_os = "linux")]
    {
        // SAFETY: the desktop entry point runs before Tauri starts any threads.
        if unsafe { x11::xlib::XInitThreads() } == 0 {
            eprintln!("MXterm could not initialize Xlib thread support");
            std::process::exit(1);
        }
    }
    m_xterm_lib::run()
}
