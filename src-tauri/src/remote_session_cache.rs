use std::collections::HashMap;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use tokio::sync::Mutex;

use crate::terminal::session::ReusableExecSession;

pub(crate) type SessionMap = Arc<Mutex<HashMap<String, CachedExecSession>>>;

#[derive(Clone)]
pub(crate) struct CachedExecSession {
    signature: String,
    pub session: Arc<Mutex<ReusableExecSession>>,
    usage: SessionUsage,
}

// Every cloned handle holds a lease, including while waiting for the exec mutex.
// The pool checks the reference count under its map lock, before cloning.
#[derive(Clone)]
struct SessionUsage(Arc<StdMutex<Instant>>);

impl SessionUsage {
    fn new() -> Self {
        Self(Arc::new(StdMutex::new(Instant::now())))
    }

    fn idle_at(&self, now: Instant, timeout: Duration) -> bool {
        Arc::strong_count(&self.0) == 1
            && now.saturating_duration_since(*self.0.lock().unwrap()) >= timeout
    }
}

impl Drop for SessionUsage {
    fn drop(&mut self) {
        *self.0.lock().unwrap() = Instant::now();
    }
}

impl CachedExecSession {
    pub fn new(signature: String, session: ReusableExecSession) -> Self {
        Self {
            signature,
            session: Arc::new(Mutex::new(session)),
            usage: SessionUsage::new(),
        }
    }

    async fn close(self) {
        self.session.lock().await.close().await;
    }
}

pub(crate) fn start_idle_reaper(sessions: &SessionMap, timeout: Duration) {
    let sessions = Arc::downgrade(sessions);
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(5)).await;
            let Some(pool) = sessions.upgrade() else {
                break;
            };
            let expired = {
                let mut entries = pool.lock().await;
                let now = Instant::now();
                let ids: Vec<_> = entries
                    .iter()
                    .filter(|(_, handle)| handle.usage.idle_at(now, timeout))
                    .map(|(id, _)| id.clone())
                    .collect();
                ids.into_iter()
                    .filter_map(|id| entries.remove(&id))
                    .collect::<Vec<_>>()
            };
            for handle in expired {
                handle.close().await;
            }
        }
    });
}

pub(crate) enum Scope {
    PerConnection,
    ActiveOnly,
}

// Concurrent opens can finish in either order. Choose the winner and apply
// the monitor's single-entry limit within the same critical section.
pub(crate) async fn store(
    pool: &SessionMap,
    id: &str,
    opened: CachedExecSession,
    scope: Scope,
) -> CachedExecSession {
    let mut entries = pool.lock().await;
    if let Some(existing) = entries
        .get(id)
        .filter(|entry| entry.signature == opened.signature)
        .cloned()
    {
        drop(entries);
        opened.close().await;
        return existing;
    }

    let mut stale = match scope {
        Scope::PerConnection => Vec::new(),
        Scope::ActiveOnly => entries.drain().map(|(_, session)| session).collect(),
    };
    if let Some(old) = entries.insert(id.to_string(), opened.clone()) {
        stale.push(old);
    }
    drop(entries);
    for session in stale {
        session.close().await;
    }
    opened
}

pub(crate) async fn lookup(
    pool: &SessionMap,
    connection_id: &str,
    signature: &str,
    timeout: Duration,
) -> Option<CachedExecSession> {
    let stale = {
        let mut entries = pool.lock().await;
        let entry = entries.get(connection_id)?;
        if can_reuse(
            &entry.signature,
            signature,
            &entry.usage,
            Instant::now(),
            timeout,
        ) {
            return Some(entry.clone());
        }
        entries.remove(connection_id)?
    };
    stale.close().await;
    None
}

fn can_reuse(
    current: &str,
    requested: &str,
    usage: &SessionUsage,
    now: Instant,
    timeout: Duration,
) -> bool {
    current == requested && !usage.idle_at(now, timeout)
}

pub(crate) async fn invalidate(pool: &SessionMap, id: &str, handle: &CachedExecSession) {
    let stale = {
        let mut entries = pool.lock().await;
        if !entries
            .get(id)
            .is_some_and(|entry| Arc::ptr_eq(&entry.session, &handle.session))
        {
            return;
        }
        entries.remove(id)
    };
    if let Some(stale) = stale {
        stale.close().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_session_idle_time_starts_when_the_last_lease_is_released() {
        let timeout = Duration::from_secs(180);
        let pool = SessionUsage::new();
        let busy = pool.clone();
        let queued = pool.clone();
        let later = Instant::now() + timeout;
        assert!(!pool.idle_at(later, timeout));
        drop(busy);
        assert!(!pool.idle_at(later, timeout));
        drop(queued);
        let released = *pool.0.lock().unwrap();
        assert!(!pool.idle_at(released + Duration::from_secs(179), timeout));
        assert!(pool.idle_at(released + timeout, timeout));
    }

    #[test]
    fn monitor_session_cache_reuses_only_matching_active_signature() {
        let timeout = Duration::from_secs(30);
        let usage = SessionUsage::new();
        let now = Instant::now();
        assert!(can_reuse("a", "a", &usage, now, timeout));
        assert!(!can_reuse("a", "b", &usage, now, timeout));
        assert!(!can_reuse("a", "a", &usage, now + timeout, timeout));
    }
}
