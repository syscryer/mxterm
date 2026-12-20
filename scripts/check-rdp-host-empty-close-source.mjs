import { readFileSync } from "node:fs";

const rdpSource = readFileSync("src-tauri/src/rdp.rs", "utf8");

const command = rdpSource.slice(rdpSource.indexOf("fn process_native_host_commands("), rdpSource.indexOf("fn prepare_activex_config_for_viewport("));
const close = rdpSource.slice(rdpSource.indexOf("fn close_activex_host_session("), rdpSource.indexOf("fn retire_native_session("));
const check = rdpSource.slice(rdpSource.indexOf("message == MX_RDP_CLOSE_IF_EMPTY"), rdpSource.indexOf("message == WM_NCCALCSIZE"));

if (!command.includes("close_activex_host_session(hwnd, state, &session_id, false)") ||
    !close.includes("if state.sessions.is_empty()") ||
    !close.includes("MX_RDP_CLOSE_IF_EMPTY") ||
    !check.includes("(*state).sessions.is_empty()") ||
    !check.includes("WM_CLOSE") ||
    command.includes("WM_CLOSE") || command.includes("PostQuitMessage")) {
  throw new Error("RDP host must recheck that no tabs remain before closing the shared window.");
}

console.log("RDP host empty-close source check passed.");
