use std::time::{Duration, Instant};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ConnectionEvent {
    Connecting,
    Connected,
    LoginComplete,
    Disconnected { reason: i32, extended: Option<i32> },
    Fatal(i32),
    Reconnecting,
    Reconnected,
    Rtt(Option<u32>),
    Dialog(bool),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Phase {
    Connecting,
    SigningIn,
    Reconnecting,
    Ready,
    Stopped(String),
}

impl Phase {
    pub fn key(&self) -> &'static str {
        match self {
            Self::Connecting => "connecting",
            Self::SigningIn => "signing_in",
            Self::Reconnecting => "reconnecting",
            Self::Ready => "ready",
            Self::Stopped(_) => "stopped",
        }
    }
}

const LATENCY_FRESHNESS: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Latency {
    pub ms: u32,
    pub stale: bool,
}

pub struct ConnectionState {
    pub phase: Phase,
    pub dialog_visible: bool,
    login_revealed: bool,
    interactive_login: bool,
    rtt: Option<(u32, Instant)>,
    started: Instant,
}

impl ConnectionState {
    pub fn new() -> Self {
        Self {
            phase: Phase::Connecting,
            dialog_visible: false,
            login_revealed: false,
            interactive_login: true,
            rtt: None,
            started: Instant::now(),
        }
    }

    pub fn viewer() -> Self {
        Self {
            interactive_login: false,
            ..Self::new()
        }
    }

    pub fn apply(&mut self, event: ConnectionEvent) {
        match event {
            ConnectionEvent::Connecting => {
                self.rtt = None;
                if !self.waiting() {
                    self.started = Instant::now();
                }
                self.phase = Phase::Connecting;
            }
            ConnectionEvent::Connected => {
                if self.waiting() {
                    self.phase = Phase::SigningIn;
                }
            }
            ConnectionEvent::LoginComplete | ConnectionEvent::Reconnected => {
                if self.waiting() {
                    self.phase = Phase::Ready;
                }
                self.dialog_visible = false;
            }
            ConnectionEvent::Disconnected { reason, extended } => {
                self.rtt = None;
                // A later disconnect must not overwrite the more specific fatal error.
                if !matches!(self.phase, Phase::Stopped(_)) {
                    self.phase = Phase::Stopped(match extended {
                        Some(code) => format!("连接已断开（原因 {reason}，扩展 {code}）"),
                        None => format!("连接已断开（原因 {reason}）"),
                    });
                }
                self.dialog_visible = false;
            }
            ConnectionEvent::Fatal(code) => {
                self.rtt = None;
                self.phase = Phase::Stopped(format!("连接失败（错误 {code}）"));
                self.dialog_visible = false;
            }
            ConnectionEvent::Reconnecting => {
                self.rtt = None;
                if self.phase != Phase::Reconnecting {
                    self.started = Instant::now();
                }
                self.phase = Phase::Reconnecting;
            }
            ConnectionEvent::Rtt(ms) => {
                // A control can report its first sample before login completes.
                if !matches!(self.phase, Phase::Stopped(_)) {
                    self.rtt = ms.map(|value| (value, Instant::now()));
                }
            }
            ConnectionEvent::Dialog(visible) => self.dialog_visible = visible,
        }
        // A manual reveal survives duplicate callbacks, but ends with this attempt.
        if !self.waiting() {
            self.login_revealed = false;
        }
    }

    pub fn waiting(&self) -> bool {
        matches!(
            self.phase,
            Phase::Connecting | Phase::SigningIn | Phase::Reconnecting
        )
    }

    pub fn visible(&self) -> bool {
        !self.dialog_visible && !self.login_revealed && self.phase != Phase::Ready
    }

    pub fn display_ready(&self) -> bool {
        self.phase == Phase::Ready
    }

    pub fn latency(&self) -> Option<Latency> {
        let (ms, received) = self.rtt?;
        self.display_ready().then(|| Latency {
            ms,
            stale: received.elapsed() >= LATENCY_FRESHNESS,
        })
    }

    pub fn latency_remaining(&self) -> Option<Duration> {
        let (_, received) = self.rtt?;
        self.display_ready()
            .then(|| LATENCY_FRESHNESS.saturating_sub(received.elapsed()))
    }

    pub fn can_show_login(&self) -> bool {
        self.interactive_login
            && self.visible()
            && matches!(self.phase, Phase::SigningIn | Phase::Reconnecting)
    }

    pub fn show_login(&mut self) {
        if self.can_show_login() {
            self.login_revealed = true;
        }
    }

    pub fn elapsed_seconds(&self) -> u64 {
        self.started.elapsed().as_secs()
    }

    pub fn status_line(&self) -> String {
        if !self.waiting() {
            return self.title().to_owned();
        }
        let seconds = self.elapsed_seconds();
        format!(
            "{}   ·   {:02}:{:02}",
            self.title(),
            seconds / 60,
            seconds % 60
        )
    }

    pub fn title(&self) -> &str {
        match &self.phase {
            Phase::Connecting => "正在连接远程桌面",
            Phase::SigningIn => "已连接，等待登录",
            Phase::Reconnecting => "正在重新连接",
            Phase::Ready => "",
            Phase::Stopped(message) => message,
        }
    }

    pub fn detail(&self) -> &str {
        if !self.waiting() {
            return "可重试连接，或关闭当前标签页";
        }
        if self.started.elapsed() >= Duration::from_secs(20) {
            "等待时间较长，请检查远端登录或认证提示。"
        } else if self.can_show_login() {
            "如需手动登录，可查看远程画面"
        } else {
            "关闭当前标签页可取消连接"
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn latency_is_local_to_the_logged_in_session_and_current_attempt() {
        let mut first = ConnectionState::new();
        let mut second = ConnectionState::new();
        first.apply(ConnectionEvent::Connected);
        first.apply(ConnectionEvent::Rtt(Some(28)));
        assert_eq!(first.latency().map(|sample| sample.ms), None);
        first.apply(ConnectionEvent::LoginComplete);
        second.apply(ConnectionEvent::LoginComplete);
        assert_eq!(second.latency().map(|sample| sample.ms), None);
        second.apply(ConnectionEvent::Rtt(Some(1268)));
        assert_eq!(first.latency().map(|sample| sample.ms), Some(28));
        assert_eq!(second.latency().map(|sample| sample.ms), Some(1268));
        first.apply(ConnectionEvent::Reconnecting);
        assert_eq!(first.latency().map(|sample| sample.ms), None);
        first.apply(ConnectionEvent::Reconnected);
        assert_eq!(first.latency().map(|sample| sample.ms), None);
        first.apply(ConnectionEvent::Rtt(Some(32)));
        assert_eq!(first.latency().map(|sample| sample.ms), Some(32));
        first.apply(ConnectionEvent::Rtt(None));
        assert_eq!(first.latency().map(|sample| sample.ms), None);
        assert!(first.display_ready());
    }

    #[test]
    fn latency_ages_independently_of_login_and_equal_reports_renew_it() {
        let mut state = ConnectionState::new();
        state.apply(ConnectionEvent::Rtt(Some(28)));
        state.rtt.as_mut().unwrap().1 -= LATENCY_FRESHNESS;
        assert_eq!(state.latency_remaining(), None);
        state.apply(ConnectionEvent::LoginComplete);
        assert_eq!(
            state.latency(),
            Some(Latency {
                ms: 28,
                stale: true
            })
        );
        assert_eq!(state.latency_remaining(), Some(Duration::ZERO));
        state.apply(ConnectionEvent::Rtt(Some(28)));
        assert_eq!(
            state.latency(),
            Some(Latency {
                ms: 28,
                stale: false
            })
        );
        assert!(state.latency_remaining().unwrap() > Duration::from_secs(59));
        state.apply(ConnectionEvent::Reconnecting);
        assert_eq!(state.latency_remaining(), None);
        state.apply(ConnectionEvent::Reconnected);
        assert_eq!(state.latency(), None);
    }

    #[test]
    fn stopped_sessions_discard_previous_and_late_samples() {
        for event in [
            ConnectionEvent::Fatal(7),
            ConnectionEvent::Disconnected {
                reason: 3,
                extended: None,
            },
        ] {
            let mut state = ConnectionState::new();
            state.apply(ConnectionEvent::LoginComplete);
            state.apply(ConnectionEvent::Rtt(Some(40)));
            state.apply(event);
            state.apply(ConnectionEvent::Rtt(Some(41)));
            assert_eq!(state.latency().map(|sample| sample.ms), None);
            assert_eq!(state.rtt, None);
            state.apply(ConnectionEvent::Connecting);
            state.apply(ConnectionEvent::LoginComplete);
            assert_eq!(state.latency().map(|sample| sample.ms), None);
        }
    }

    #[test]
    fn ready_only_follows_login_and_stale_login_does_not_revive_a_stopped_session() {
        let mut state = ConnectionState::new();
        state.apply(ConnectionEvent::Connected);
        assert_eq!(state.phase.key(), "signing_in");
        state.apply(ConnectionEvent::Fatal(7));
        state.apply(ConnectionEvent::LoginComplete);
        assert_eq!(state.phase.key(), "stopped");
        state.apply(ConnectionEvent::Connecting);
        state.apply(ConnectionEvent::LoginComplete);
        assert_eq!(state.phase.key(), "ready");
    }

    #[test]
    fn slow_connections_wait_for_login_event() {
        let mut state = ConnectionState::new();
        state.started = Instant::now() - Duration::from_secs(60);
        state.apply(ConnectionEvent::Connected);
        assert!(!state.display_ready());
        assert!(state.visible());
        assert!(state.waiting());
        assert!(state.detail().contains("等待时间较长"));
        assert!(state.can_show_login());
        assert!(state.status_line().starts_with("已连接，等待登录"));
        assert!(state.status_line().contains("01:"));
        state.apply(ConnectionEvent::LoginComplete);
        assert!(state.display_ready());
        assert!(!state.visible());
    }

    #[test]
    fn dialogs_restore_pending_feedback_and_fatal_reason_survives_disconnect() {
        let mut state = ConnectionState::new();
        state.apply(ConnectionEvent::Dialog(true));
        state.apply(ConnectionEvent::Connecting);
        assert!(!state.visible());
        state.apply(ConnectionEvent::Dialog(false));
        assert!(state.visible());
        state.apply(ConnectionEvent::Fatal(7));
        state.apply(ConnectionEvent::Disconnected {
            reason: 0,
            extended: None,
        });
        state.apply(ConnectionEvent::LoginComplete);
        assert_eq!(state.status_line(), "连接失败（错误 7）");
        assert!(!state.can_show_login());
        assert!(!state.waiting());
    }

    #[test]
    fn manual_login_only_reveals_the_current_attempt_and_never_marks_it_ready() {
        let mut state = ConnectionState::new();
        state.show_login();
        assert!(state.visible());
        state.apply(ConnectionEvent::Connected);
        state.apply(ConnectionEvent::Dialog(true));
        state.show_login();
        state.apply(ConnectionEvent::Dialog(false));
        assert!(state.can_show_login());
        state.show_login();
        state.apply(ConnectionEvent::Dialog(true));
        state.apply(ConnectionEvent::Dialog(false));
        state.apply(ConnectionEvent::Connected);
        assert!(!state.visible());
        assert!(!state.display_ready());
        assert_eq!(state.phase, Phase::SigningIn);
        state.apply(ConnectionEvent::LoginComplete);
        assert!(state.display_ready());
        state.apply(ConnectionEvent::Reconnecting);
        assert!(state.can_show_login());
        state.show_login();
        state.apply(ConnectionEvent::Reconnecting);
        assert!(!state.visible());
        state.apply(ConnectionEvent::Fatal(7));
        state.show_login();
        assert!(state.visible());
        assert!(!state.can_show_login());
        state.apply(ConnectionEvent::Connecting);
        state.apply(ConnectionEvent::Connected);
        assert!(state.can_show_login());
    }

    #[test]
    fn reconnect_has_its_own_lifecycle() {
        let mut state = ConnectionState::new();
        state.apply(ConnectionEvent::LoginComplete);
        state.apply(ConnectionEvent::Reconnecting);
        assert!(state.visible());
        assert!(state.can_show_login());
        assert!(state.status_line().starts_with("正在重新连接"));
        state.apply(ConnectionEvent::Reconnected);
        assert!(!state.visible());
        state.apply(ConnectionEvent::Disconnected {
            reason: 3,
            extended: Some(5),
        });
        assert!(state.title().contains("原因 3，扩展 5"));
        state.apply(ConnectionEvent::Connecting);
        assert!(state.waiting());
    }
}
