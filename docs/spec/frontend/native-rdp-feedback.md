# Native RDP connection feedback

The Windows RDP desktop is an ActiveX child HWND outside the React tree. Connection feedback uses the existing child surface inside the same tab. It never opens a separate dialog or changes ActiveX visibility, sizing or connection state.

## Contract

- `rdpLaunchConnection` reads resolved app tokens through the lazy shared `nativeAppearance` helper. The optional `appearance` request field contains native RGB colors and the reduced-motion preference; it does not belong to the saved connection profile.
- The native surface snapshots light, explicit dark, or system-dark appearance at launch. Changing theme while a native session is open takes effect on its next launch. Older callers without appearance use Windows system colors and a static indicator.
- Keep the feedback surface centered below the tabs throughout connection, sign-in, automatic reconnection and terminal failure. Reserve the action row from the first frame so the icon, name and status stay in place. Preserve the original failure codes and retry action.
- `OnConnected` updates the status to waiting for login. During this phase and automatic reconnection, “显示登录界面” reveals the underlying desktop and returns keyboard focus to the control. The action applies only to the active tab and current attempt. It never marks a login, starts a retry or changes display negotiation. Only `OnLoginComplete` / `OnLoginCompleted` or `OnAutoReconnected` signals success.
- While waiting, show elapsed minutes and seconds from the current attempt's monotonic start time. Update the text once per second. The animated dots indicate activity only and are static for reduced motion.
- Waiting longer than 20 seconds changes the hint only. It does not create a timeout, failure, or success state.
- The initial resolution is configured before Connect. Subsequent display updates wait for login completion, then restart the existing resize retry window, including for slow logins. Transport connection alone does not guarantee that the server accepts display updates.
- Authentication/dialog events temporarily hide feedback so remote prompts remain operable. Closing a dialog restores pending feedback unless the user already revealed the desktop. A failed attempt must always restore the retry action.
- Disconnect and fatal events stop animation and retain numeric reason codes. Do not treat every Classic `OnLogonError` as fatal: some codes are informational.
- Retry reuses the control with a fresh event subscription and state. It must not store a second copy of credentials. Closing the native tab cancels the session through the existing close path.
- COM callbacks enqueue values and post a host message. They must not borrow host state, call Connect/Disconnect, or mutate byref decision parameters.
- Drop the subscription before disconnecting or destroying its control. Inactive tabs hide their feedback; only the active pending tab runs the animation timer. This timer must never initiate display negotiation.
- Switching native tabs must raise and paint the target control before hiding the previous one, in either direction. Keep resize grips and the selected tab's feedback above the desktop. Ordinary window activation restores focus without cycling visibility.
- Remember the last successful display update per session. A tab switch reuses it when dimensions and scale are unchanged. Invalidate it on a fresh login or reconnection. Never negotiate the minimized window's dimensions.

## Verification

- Run TypeScript checking, production build, startup module boundary checking, Rust formatting, and the focused `rdp::` tests.
- Windows ignored tests explicitly create installed controls or native preview windows. They never connect to a remote server. The native preview covers active/inactive visibility, authentication dialogs, login completion, retry routing, dark colors and reduced motion.
- The native tab test switches between two local MSTSC controls at two widths and checks window order at the moment the outgoing control is hidden. Also verify minimize/restore and keyboard input against live desktops. Window order alone cannot establish remote frame readiness.
- The Windows test executable needs the Common Controls v6 manifest used by the desktop application. If the test runner exits with `0xc0000139`, add this dependency to a disposable test executable with the Windows SDK manifest tool before running assertions. Do not count `--no-run` as passing tests.
- Verify actual remote login, slow login, certificate prompts, disconnect/retry, automatic reconnection, multiple tabs, and DPI changes in the desktop app. The login-completed event is not a first-frame guarantee.
- On the current Windows machine, Classic subscription and cleanup are verified against the installed COM control. Creating the Modern control independently returns `0x80070005`; its event mapping is tested through IDispatch, while actual Modern control integration still needs an environment that supports it.
