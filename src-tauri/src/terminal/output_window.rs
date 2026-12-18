use std::sync::Mutex;
use tokio::sync::Notify;

const HIGH_WATER: u64 = 256 * 1024;
const LOW_WATER: u64 = HIGH_WATER / 2;
// Tiny writes also occupy an IPC envelope and a frontend queue entry.
const MIN_COST: u64 = 1024;

#[derive(Default)]
struct Progress {
    sent: u64,
    parsed: u64,
    closed: bool,
}

/// One producer per session. Cumulative cursors make repeated and late ACKs safe.
#[derive(Default)]
pub(super) struct OutputWindow {
    progress: Mutex<Progress>,
    resume: Notify,
}

impl OutputWindow {
    pub async fn reserve(&self, bytes: usize) -> Option<u64> {
        let cost = (bytes as u64).max(MIN_COST);
        debug_assert!(cost <= HIGH_WATER - LOW_WATER);
        let mut paused = false;
        loop {
            {
                let mut state = self.progress.lock().unwrap();
                if state.closed {
                    return None;
                }
                let pending = state.sent - state.parsed;
                if pending + cost <= HIGH_WATER && (!paused || pending <= LOW_WATER) {
                    state.sent += cost;
                    return Some(state.sent);
                }
                paused = true;
            }
            // notify_one retains a permit if the ACK races the start of this wait.
            self.resume.notified().await;
        }
    }

    pub fn acknowledge(&self, cursor: u64) {
        let mut state = self.progress.lock().unwrap();
        if cursor > state.parsed && cursor <= state.sent {
            state.parsed = cursor;
            if state.sent - cursor <= LOW_WATER {
                self.resume.notify_one();
            }
        }
    }

    pub fn close(&self) {
        self.progress.lock().unwrap().closed = true;
        self.resume.notify_one();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn sessions_pause_independently_and_resume_only_on_valid_parser_progress() {
        tauri::async_runtime::block_on(async {
            let slow = OutputWindow::default();
            let fast = OutputWindow::default();
            for i in 1..=8 {
                assert_eq!(slow.reserve(32768).await, Some(i * 32768));
            }
            let mut waiting = Box::pin(slow.reserve(32768));
            let tick = Duration::from_millis(10);
            assert!(tokio::time::timeout(tick, &mut waiting).await.is_err());
            assert_eq!(fast.reserve(1).await, Some(MIN_COST));
            slow.acknowledge(HIGH_WATER + 1);
            slow.acknowledge(32768);
            slow.acknowledge(32768);
            slow.acknowledge(1);
            assert!(tokio::time::timeout(tick, &mut waiting).await.is_err());
            slow.acknowledge(LOW_WATER);
            assert_eq!(
                tokio::time::timeout(Duration::from_secs(1), waiting)
                    .await
                    .unwrap(),
                Some(HIGH_WATER + 32768)
            );
        });
    }

    #[test]
    fn close_wakes_a_reader_blocked_by_tiny_packets() {
        tauri::async_runtime::block_on(async {
            let window = OutputWindow::default();
            for _ in 0..HIGH_WATER / MIN_COST {
                window.reserve(1).await.unwrap();
            }
            let mut waiting = Box::pin(window.reserve(1));
            assert!(
                tokio::time::timeout(Duration::from_millis(10), &mut waiting)
                    .await
                    .is_err()
            );
            window.close();
            assert_eq!(
                tokio::time::timeout(Duration::from_secs(1), waiting)
                    .await
                    .unwrap(),
                None
            );
        });
    }
}
