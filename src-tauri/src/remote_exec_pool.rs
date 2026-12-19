use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tauri::AppHandle;
use tokio::sync::{watch, Mutex, OwnedRwLockReadGuard, RwLock};

use crate::app_error::AppError;
use crate::ssh_config::ResolvedSshConfig;
use crate::terminal::session::{
    wait_for_cancellation, ExecOutput, ExecOutputChunkCallback, ReusableExecSession,
    SshConnectionContext,
};

const DEFAULT_REMOTE_EXEC_SESSION_IDLE_TIMEOUT_MS: u64 = 180_000;
const DEFAULT_REMOTE_EXEC_MAX_CACHED_SESSIONS: usize = 4;

#[derive(Clone)]
pub(crate) struct RemoteExecSessionPool {
    options: RemoteExecSessionPoolOptions,
    sessions: Arc<Mutex<HashMap<String, RemoteExecSessionHandle>>>,
}

#[derive(Clone, Copy)]
pub(crate) struct RemoteExecSessionPoolOptions {
    pub idle_timeout_ms: u64,
    pub max_cached_sessions: usize,
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub(crate) enum RemoteExecRetry {
    None,
    ReconnectOnce,
}

#[derive(Clone)]
struct RemoteExecSessionHandle {
    signature: String,
    connection_id: String,
    in_flight: Arc<AtomicU32>,
    closed: Arc<AtomicBool>,
    last_used_ms: Arc<AtomicU64>,
    session: Arc<RwLock<ReusableExecSession>>,
}

struct RemoteExecUseGuard {
    in_flight: Arc<AtomicU32>,
}

#[derive(Clone, Debug)]
struct RemoteExecSessionMeta {
    signature: String,
    last_used_ms: u64,
}

impl Default for RemoteExecSessionPool {
    fn default() -> Self {
        Self::new(RemoteExecSessionPoolOptions::default())
    }
}

impl Default for RemoteExecSessionPoolOptions {
    fn default() -> Self {
        Self {
            idle_timeout_ms: DEFAULT_REMOTE_EXEC_SESSION_IDLE_TIMEOUT_MS,
            max_cached_sessions: DEFAULT_REMOTE_EXEC_MAX_CACHED_SESSIONS,
        }
    }
}

impl RemoteExecSessionPool {
    pub(crate) fn new(options: RemoteExecSessionPoolOptions) -> Self {
        Self {
            options,
            sessions: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub(crate) async fn exec(
        &self,
        app: &AppHandle,
        config: &ResolvedSshConfig,
        command: &str,
        retry: RemoteExecRetry,
    ) -> Result<ExecOutput, AppError> {
        self.exec_with_connector(config, command, retry, || {
            ReusableExecSession::connect_resolved(app, config)
        })
        .await
    }

    pub(crate) async fn exec_with_context(
        &self,
        context: &SshConnectionContext,
        config: &ResolvedSshConfig,
        command: &str,
        retry: RemoteExecRetry,
    ) -> Result<ExecOutput, AppError> {
        self.exec_with_connector(config, command, retry, || {
            ReusableExecSession::connect_resolved_with_context(context, config)
        })
        .await
    }

    pub(crate) async fn warm_with_context(
        &self,
        context: &SshConnectionContext,
        config: &ResolvedSshConfig,
    ) -> Result<(), AppError> {
        let handle = self
            .session_handle_with_connector(config, &|| {
                ReusableExecSession::connect_resolved_with_context(context, config)
            })
            .await?;
        self.mark_handle_used(&handle);
        Ok(())
    }

    pub(crate) async fn invalidate_connection(&self, connection_id: &str) {
        let removed = self.sessions.lock().await.remove(connection_id);
        if let Some(handle) = removed {
            self.close_handle(handle).await;
        }
    }

    pub(crate) async fn invalidate_connection_detached(&self, connection_id: &str) {
        let removed = self.sessions.lock().await.remove(connection_id);
        if let Some(handle) = removed {
            self.spawn_close_handle(handle);
        }
    }

    pub(crate) async fn exec_with_stdout_chunks(
        &self,
        app: &AppHandle,
        config: &ResolvedSshConfig,
        command: &str,
        chunks: ExecOutputChunkCallback,
    ) -> Result<ExecOutput, AppError> {
        let connect = || ReusableExecSession::connect_resolved(app, config);
        let (handle, use_guard, session) =
            self.acquire_open_session(config, &connect, None).await?;
        let result = {
            let _use_guard = use_guard;
            let session = session;
            session.exec_with_stdout_chunks(command, chunks).await
        };

        match result {
            Ok(output) => {
                self.mark_handle_used(&handle);
                Ok(output)
            }
            Err(error) => {
                self.invalidate_handle_detached(&config.connection_id, &handle)
                    .await;
                Err(error)
            }
        }
    }

    pub(crate) async fn exec_with_stdout_chunks_cancellable(
        &self,
        app: &AppHandle,
        config: &ResolvedSshConfig,
        command: &str,
        chunks: ExecOutputChunkCallback,
        cancel: watch::Receiver<bool>,
    ) -> Result<(ExecOutput, bool), AppError> {
        let connect = || ReusableExecSession::connect_resolved(app, config);
        let Some((handle, use_guard, session)) = self
            .acquire_open_session_or_cancel(config, &connect, Some(&cancel))
            .await?
        else {
            return Ok((
                ExecOutput {
                    stdout: Vec::new(),
                    stderr: Vec::new(),
                    exit_status: None,
                },
                true,
            ));
        };
        let result = {
            let _use_guard = use_guard;
            let session = session;
            session
                .exec_with_stdout_chunks_cancellable(command, chunks, cancel)
                .await
        };
        if result.is_ok() {
            self.mark_handle_used(&handle);
        } else {
            self.invalidate_handle_detached(&config.connection_id, &handle)
                .await;
        }
        result
    }

    async fn exec_with_connector<F, Fut>(
        &self,
        config: &ResolvedSshConfig,
        command: &str,
        retry: RemoteExecRetry,
        connect: F,
    ) -> Result<ExecOutput, AppError>
    where
        F: Fn() -> Fut,
        Fut: Future<Output = Result<ReusableExecSession, AppError>>,
    {
        let (handle, use_guard, session) =
            self.acquire_open_session(config, &connect, None).await?;
        let result = {
            let _use_guard = use_guard;
            let session = session;
            session.exec(command).await
        };

        match result {
            Ok(output) => {
                self.mark_handle_used(&handle);
                Ok(output)
            }
            Err(error) => {
                self.invalidate_handle_detached(&config.connection_id, &handle)
                    .await;
                if retry == RemoteExecRetry::ReconnectOnce {
                    let (refreshed, refreshed_guard, refreshed_session) =
                        self.acquire_open_session(config, &connect, None).await?;
                    let retry_result = {
                        let _use_guard = refreshed_guard;
                        let session = refreshed_session;
                        session.exec(command).await
                    };
                    if retry_result.is_ok() {
                        self.mark_handle_used(&refreshed);
                    } else {
                        self.invalidate_handle_detached(&config.connection_id, &refreshed)
                            .await;
                    }
                    retry_result
                } else {
                    Err(error)
                }
            }
        }
    }

    async fn acquire_open_session<F, Fut>(
        &self,
        config: &ResolvedSshConfig,
        connect: &F,
        cancel: Option<&watch::Receiver<bool>>,
    ) -> Result<
        (
            RemoteExecSessionHandle,
            RemoteExecUseGuard,
            OwnedRwLockReadGuard<ReusableExecSession>,
        ),
        AppError,
    >
    where
        F: Fn() -> Fut,
        Fut: Future<Output = Result<ReusableExecSession, AppError>>,
    {
        match self
            .acquire_open_session_or_cancel(config, connect, cancel)
            .await?
        {
            Some(acquired) => Ok(acquired),
            None => unreachable!("acquire_open_session without cancel cannot be cancelled"),
        }
    }

    async fn acquire_open_session_or_cancel<F, Fut>(
        &self,
        config: &ResolvedSshConfig,
        connect: &F,
        cancel: Option<&watch::Receiver<bool>>,
    ) -> Result<
        Option<(
            RemoteExecSessionHandle,
            RemoteExecUseGuard,
            OwnedRwLockReadGuard<ReusableExecSession>,
        )>,
        AppError,
    >
    where
        F: Fn() -> Fut,
        Fut: Future<Output = Result<ReusableExecSession, AppError>>,
    {
        for attempt in 0..2 {
            let handle = match cancel {
                Some(cancel) => tokio::select! {
                    biased;
                    _ = wait_for_cancellation(cancel.clone()) => return Ok(None),
                    handle = self.session_handle_with_connector(config, connect) => handle?,
                },
                None => self.session_handle_with_connector(config, connect).await?,
            };
            let use_guard = begin_handle_use(&handle);
            let session = match cancel {
                Some(cancel) => tokio::select! {
                    biased;
                    _ = wait_for_cancellation(cancel.clone()) => return Ok(None),
                    session = Arc::clone(&handle.session).read_owned() => session,
                },
                None => Arc::clone(&handle.session).read_owned().await,
            };
            if !handle.closed.load(Ordering::SeqCst) || attempt == 1 {
                return Ok(Some((handle, use_guard, session)));
            }
            drop(session);
            drop(use_guard);
            self.invalidate_handle_detached(&config.connection_id, &handle)
                .await;
        }
        unreachable!("loop returns on attempt == 1")
    }

    async fn session_handle_with_connector<F, Fut>(
        &self,
        config: &ResolvedSshConfig,
        connect: &F,
    ) -> Result<RemoteExecSessionHandle, AppError>
    where
        F: Fn() -> Fut,
        Fut: Future<Output = Result<ReusableExecSession, AppError>>,
    {
        let now_ms = now_millis();
        let signature = config.signature();

        self.prune_idle_sessions(now_ms).await;

        if let Some(existing) = self.lookup_handle(&config.connection_id).await {
            let last_used_ms = existing.last_used_ms.load(Ordering::Relaxed);
            let meta = RemoteExecSessionMeta {
                signature: existing.signature.clone(),
                last_used_ms,
            };
            // A long-running command can legitimately outlive the idle window.
            // Keep open busy handles reusable so sibling channels on the same
            // SSH connection are not disrupted.
            if !existing.closed.load(Ordering::SeqCst)
                && existing.signature == signature
                && (handle_is_busy(&existing)
                    || can_reuse_remote_exec_session(
                        &meta,
                        &signature,
                        self.options.idle_timeout_ms,
                        now_ms,
                    ))
            {
                return Ok(existing);
            }
            self.invalidate_handle_detached(&config.connection_id, &existing)
                .await;
        }

        self.connect_and_store(config, connect().await?).await
    }

    async fn lookup_handle(&self, connection_id: &str) -> Option<RemoteExecSessionHandle> {
        self.sessions.lock().await.get(connection_id).cloned()
    }

    async fn connect_and_store(
        &self,
        config: &ResolvedSshConfig,
        session: ReusableExecSession,
    ) -> Result<RemoteExecSessionHandle, AppError> {
        self.prune_extra_sessions(&config.connection_id).await;

        let new_handle = RemoteExecSessionHandle {
            signature: config.signature(),
            connection_id: config.connection_id.clone(),
            in_flight: Arc::new(AtomicU32::new(0)),
            closed: Arc::new(AtomicBool::new(false)),
            last_used_ms: Arc::new(AtomicU64::new(now_millis())),
            session: Arc::new(RwLock::new(session)),
        };

        let replaced = {
            let mut sessions = self.sessions.lock().await;
            if let Some(existing) = sessions.get(&config.connection_id).cloned() {
                if !existing.closed.load(Ordering::SeqCst)
                    && existing.signature == new_handle.signature
                {
                    existing
                } else {
                    sessions.insert(config.connection_id.clone(), new_handle.clone());
                    drop(sessions);
                    self.spawn_close_handle(existing);
                    return Ok(new_handle);
                }
            } else {
                sessions.insert(config.connection_id.clone(), new_handle.clone());
                return Ok(new_handle);
            }
        };

        self.spawn_close_handle(new_handle);
        Ok(replaced)
    }

    async fn prune_idle_sessions(&self, now_ms: u64) {
        let evicted = {
            let mut sessions = self.sessions.lock().await;
            let expired_ids = sessions
                .iter()
                .filter_map(|(connection_id, handle)| {
                    if handle_is_busy(handle) {
                        return None;
                    }
                    let meta = RemoteExecSessionMeta {
                        signature: handle.signature.clone(),
                        last_used_ms: handle.last_used_ms.load(Ordering::Relaxed),
                    };
                    (!can_reuse_remote_exec_session(
                        &meta,
                        &handle.signature,
                        self.options.idle_timeout_ms,
                        now_ms,
                    ))
                    .then(|| connection_id.clone())
                })
                .collect::<Vec<_>>();
            expired_ids
                .into_iter()
                .filter_map(|connection_id| sessions.remove(&connection_id))
                .collect::<Vec<_>>()
        };

        for handle in evicted {
            self.spawn_close_handle(handle);
        }
    }

    async fn prune_extra_sessions(&self, active_connection_id: &str) {
        if self.options.max_cached_sessions == 0 {
            return;
        }

        // Perform candidate selection and removal under a single lock so a
        // session cannot turn busy between selection and eviction.
        let evicted = {
            let mut sessions = self.sessions.lock().await;
            let other_count = sessions
                .keys()
                .filter(|connection_id| connection_id.as_str() != active_connection_id)
                .count();
            let remove_count =
                other_count.saturating_sub(self.options.max_cached_sessions.saturating_sub(1));
            if remove_count == 0 {
                return;
            }

            let mut candidates = sessions
                .iter()
                .filter(|(connection_id, handle)| {
                    connection_id.as_str() != active_connection_id && !handle_is_busy(handle)
                })
                .map(|(connection_id, handle)| {
                    (
                        handle.last_used_ms.load(Ordering::Relaxed),
                        connection_id.clone(),
                    )
                })
                .collect::<Vec<_>>();
            candidates
                .sort_by(|left, right| left.0.cmp(&right.0).then_with(|| left.1.cmp(&right.1)));

            candidates
                .into_iter()
                .take(remove_count)
                .filter_map(|(_, connection_id)| sessions.remove(&connection_id))
                .collect::<Vec<_>>()
        };

        for handle in evicted {
            self.spawn_close_handle(handle);
        }
    }

    async fn invalidate_handle_detached(
        &self,
        connection_id: &str,
        handle: &RemoteExecSessionHandle,
    ) {
        let removed = self.remove_handle_if_current(connection_id, handle).await;
        if let Some(stale) = removed {
            self.spawn_close_handle(stale);
        }
    }

    async fn remove_handle_if_current(
        &self,
        connection_id: &str,
        handle: &RemoteExecSessionHandle,
    ) -> Option<RemoteExecSessionHandle> {
        let mut sessions = self.sessions.lock().await;
        if let Some(current) = sessions.get(connection_id) {
            if Arc::ptr_eq(&current.session, &handle.session) {
                return sessions.remove(connection_id);
            }
        }
        None
    }

    fn spawn_close_handle(&self, handle: RemoteExecSessionHandle) {
        let pool = self.clone();
        tokio::spawn(async move {
            pool.close_handle(handle).await;
        });
    }

    async fn close_handle(&self, handle: RemoteExecSessionHandle) {
        let session = handle.session.write().await;
        if !handle.closed.swap(true, Ordering::SeqCst) {
            session.close().await;
        }
    }

    fn mark_handle_used(&self, handle: &RemoteExecSessionHandle) {
        handle.last_used_ms.store(now_millis(), Ordering::Relaxed);
        self.schedule_idle_prune(handle.clone());
    }

    fn schedule_idle_prune(&self, handle: RemoteExecSessionHandle) {
        let idle_timeout_ms = self.options.idle_timeout_ms;
        if idle_timeout_ms == 0 {
            return;
        }

        let pool = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(idle_timeout_ms.saturating_add(1_000))).await;
            pool.prune_idle_handle_if_expired(&handle).await;
        });
    }

    async fn prune_idle_handle_if_expired(&self, handle: &RemoteExecSessionHandle) {
        let now_ms = now_millis();
        let removed = {
            let mut sessions = self.sessions.lock().await;
            let Some(current) = sessions.get(&handle.connection_id) else {
                return;
            };
            if !Arc::ptr_eq(&current.session, &handle.session) || handle_is_busy(current) {
                return;
            }
            let last_used_ms = current.last_used_ms.load(Ordering::Relaxed);
            if now_ms.saturating_sub(last_used_ms) <= self.options.idle_timeout_ms {
                return;
            }
            sessions.remove(&handle.connection_id)
        };

        if let Some(stale) = removed {
            self.spawn_close_handle(stale);
        }
    }
}

impl Drop for RemoteExecUseGuard {
    fn drop(&mut self) {
        self.in_flight.fetch_sub(1, Ordering::SeqCst);
    }
}

fn begin_handle_use(handle: &RemoteExecSessionHandle) -> RemoteExecUseGuard {
    handle.in_flight.fetch_add(1, Ordering::SeqCst);
    RemoteExecUseGuard {
        in_flight: Arc::clone(&handle.in_flight),
    }
}

fn handle_is_busy(handle: &RemoteExecSessionHandle) -> bool {
    handle.in_flight.load(Ordering::SeqCst) > 0
}

fn can_reuse_remote_exec_session(
    meta: &RemoteExecSessionMeta,
    signature: &str,
    idle_timeout_ms: u64,
    now_ms: u64,
) -> bool {
    meta.signature == signature && now_ms.saturating_sub(meta.last_used_ms) <= idle_timeout_ms
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex as StdMutex};
    use std::time::Duration;

    use russh::Channel;
    use tokio::sync::Notify;

    use super::{
        can_reuse_remote_exec_session, RemoteExecRetry, RemoteExecSessionMeta,
        RemoteExecSessionPool, RemoteExecSessionPoolOptions, RemoteExecUseGuard,
    };
    use crate::connections::{
        ConnectionAdvancedConfig, ConnectionAuthKind, ConnectionJumpConfig, ConnectionProxyConfig,
    };
    use crate::known_hosts::host_key_info;
    use crate::ssh_config::ResolvedSshConfig;
    use crate::storage_repository::StorageRepository;
    use crate::storage_vault::{InMemorySecretStore, SecretStore};
    use crate::terminal::session::ReusableExecSession;

    #[derive(Clone, Default)]
    struct ConcurrentExecState {
        connections: Arc<AtomicUsize>,
        seen_commands: Arc<StdMutex<Vec<String>>>,
        first_ready: Arc<Notify>,
        release_first: Arc<Notify>,
        slow_closed: Arc<AtomicBool>,
        slow_channel: Arc<StdMutex<Option<russh::ChannelId>>>,
    }

    struct ConcurrentExecServer {
        state: ConcurrentExecState,
    }

    impl russh::server::Handler for ConcurrentExecServer {
        type Error = russh::Error;

        async fn auth_none(&mut self, _: &str) -> Result<russh::server::Auth, Self::Error> {
            Ok(russh::server::Auth::Accept)
        }

        async fn channel_open_session(
            &mut self,
            _: Channel<russh::server::Msg>,
            _: &mut russh::server::Session,
        ) -> Result<bool, Self::Error> {
            Ok(true)
        }

        async fn exec_request(
            &mut self,
            channel: russh::ChannelId,
            command: &[u8],
            session: &mut russh::server::Session,
        ) -> Result<(), Self::Error> {
            session.channel_success(channel)?;
            let command_text = String::from_utf8_lossy(command).to_string();
            self.state
                .seen_commands
                .lock()
                .unwrap()
                .push(command_text.clone());

            match command_text.as_str() {
                "first_wait" => {
                    let handle = session.handle();
                    let first_ready = Arc::clone(&self.state.first_ready);
                    let release_first = Arc::clone(&self.state.release_first);
                    tokio::spawn(async move {
                        first_ready.notify_one();
                        release_first.notified().await;
                        let _ = handle.data(channel, b"FIRST_OK".to_vec()).await;
                        let _ = handle.exit_status_request(channel, 0).await;
                        let _ = handle.eof(channel).await;
                        let _ = handle.close(channel).await;
                    });
                }
                "second_release" => {
                    self.state.release_first.notify_waiters();
                    session.data(channel, b"SECOND_OK".to_vec())?;
                    session.exit_status_request(channel, 0)?;
                    session.eof(channel)?;
                    session.close(channel)?;
                }
                "slow_hang" => {
                    *self.state.slow_channel.lock().unwrap() = Some(channel);
                    self.state.first_ready.notify_one();
                }
                "slow_gated" => {
                    let handle = session.handle();
                    let first_ready = Arc::clone(&self.state.first_ready);
                    let release_first = Arc::clone(&self.state.release_first);
                    tokio::spawn(async move {
                        first_ready.notify_one();
                        release_first.notified().await;
                        let _ = handle.data(channel, b"GATED_OK".to_vec()).await;
                        let _ = handle.exit_status_request(channel, 0).await;
                        let _ = handle.eof(channel).await;
                        let _ = handle.close(channel).await;
                    });
                }
                other => {
                    let body = format!("OK:{other}").into_bytes();
                    session.data(channel, body)?;
                    session.exit_status_request(channel, 0)?;
                    session.eof(channel)?;
                    session.close(channel)?;
                }
            }
            Ok(())
        }

        async fn channel_close(
            &mut self,
            channel: russh::ChannelId,
            _: &mut russh::server::Session,
        ) -> Result<(), Self::Error> {
            if *self.state.slow_channel.lock().unwrap() == Some(channel) {
                self.state.slow_closed.store(true, Ordering::SeqCst);
            }
            Ok(())
        }
    }

    fn test_ssh_config(connection_id: &str) -> ResolvedSshConfig {
        ResolvedSshConfig {
            connection_id: connection_id.to_string(),
            host: format!("{connection_id}.invalid"),
            port: 22,
            username: "test".to_string(),
            auth_kind: ConnectionAuthKind::Password,
            password: Some("pw".to_string()),
            private_key_path: None,
            private_key_passphrase: None,
            proxy: ConnectionProxyConfig::default(),
            jump: ConnectionJumpConfig::default(),
            advanced: ConnectionAdvancedConfig::default(),
        }
    }

    fn setup_trusted_key(
        root: &std::path::Path,
        secrets: &Arc<dyn SecretStore>,
        hosts: &[&str],
    ) -> russh::keys::ssh_key::PrivateKey {
        let keypair = russh::keys::ssh_key::private::Ed25519Keypair::from_seed(&[47; 32]);
        let key = russh::keys::ssh_key::PrivateKey::new(keypair.into(), "pool test only").unwrap();
        let repo = StorageRepository::open_root(root, Arc::clone(secrets)).unwrap();
        for host in hosts {
            repo.known_host_trust(host_key_info(host, 22, key.public_key()), "test")
                .unwrap();
        }
        key
    }

    async fn connect_virtual_exec(
        root: &std::path::Path,
        secrets: &Arc<dyn SecretStore>,
        host: &str,
        key: &russh::keys::ssh_key::PrivateKey,
        state: ConcurrentExecState,
    ) -> ReusableExecSession {
        state.connections.fetch_add(1, Ordering::SeqCst);
        let (client_stream, server_stream) = tokio::io::duplex(65536);
        let server_key = key.clone();
        tokio::spawn(async move {
            let _ = russh::server::run_stream(
                Arc::new(russh::server::Config {
                    keys: vec![server_key],
                    ..Default::default()
                }),
                server_stream,
                ConcurrentExecServer { state },
            )
            .await;
        });
        ReusableExecSession::connect_test_stream(root, Arc::clone(secrets), host, client_stream)
            .await
    }

    #[test]
    fn reuse_requires_matching_signature() {
        let meta = RemoteExecSessionMeta {
            signature: "old".to_string(),
            last_used_ms: 100,
        };

        assert!(!can_reuse_remote_exec_session(&meta, "new", 1_000, 200));
    }

    #[test]
    fn reuse_rejects_idle_sessions() {
        let meta = RemoteExecSessionMeta {
            signature: "same".to_string(),
            last_used_ms: 100,
        };

        assert!(!can_reuse_remote_exec_session(&meta, "same", 50, 200));
        assert!(can_reuse_remote_exec_session(&meta, "same", 100, 200));
    }

    #[test]
    fn use_guard_releases_in_flight_counter_on_drop() {
        let in_flight = Arc::new(AtomicU32::new(1));

        {
            let _guard = RemoteExecUseGuard {
                in_flight: Arc::clone(&in_flight),
            };
            assert_eq!(in_flight.load(Ordering::SeqCst), 1);
        }

        assert_eq!(in_flight.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn same_connection_runs_concurrent_channels_without_blocking() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let root = tempfile::tempdir().unwrap();
            let secrets: Arc<dyn SecretStore> = Arc::new(InMemorySecretStore::default());
            let config = test_ssh_config("conn-a");
            let key = setup_trusted_key(root.path(), &secrets, &[&config.host]);
            let state = ConcurrentExecState::default();
            let pool = RemoteExecSessionPool::default();

            let pool_a = pool.clone();
            let cfg_a = config.clone();
            let root_a = root.path().to_path_buf();
            let secrets_a = Arc::clone(&secrets);
            let key_a = key.clone();
            let state_a = state.clone();
            let first = tokio::spawn(async move {
                pool_a
                    .exec_with_connector(&cfg_a, "first_wait", RemoteExecRetry::None, || {
                        let root = root_a.clone();
                        let secrets = Arc::clone(&secrets_a);
                        let host = cfg_a.host.clone();
                        let key = key_a.clone();
                        let state = state_a.clone();
                        async move {
                            Ok(connect_virtual_exec(&root, &secrets, &host, &key, state).await)
                        }
                    })
                    .await
            });

            tokio::time::timeout(Duration::from_secs(3), state.first_ready.notified())
                .await
                .unwrap();

            let second = tokio::time::timeout(
                Duration::from_secs(3),
                pool.exec_with_connector(
                    &config,
                    "second_release",
                    RemoteExecRetry::None,
                    || async {
                        panic!("second command should reuse existing pooled connection");
                    },
                ),
            )
            .await
            .unwrap()
            .unwrap();

            let first = tokio::time::timeout(Duration::from_secs(3), first)
                .await
                .unwrap()
                .unwrap()
                .unwrap();

            assert_eq!(first.stdout, b"FIRST_OK");
            assert_eq!(second.stdout, b"SECOND_OK");
            assert_eq!(state.connections.load(Ordering::SeqCst), 1);
        });
    }

    #[test]
    fn dropping_one_concurrent_command_preserves_sibling_channel() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let root = tempfile::tempdir().unwrap();
            let secrets: Arc<dyn SecretStore> = Arc::new(InMemorySecretStore::default());
            let config = test_ssh_config("conn-b");
            let key = setup_trusted_key(root.path(), &secrets, &[&config.host]);
            let state = ConcurrentExecState::default();
            let pool = RemoteExecSessionPool::default();

            let pool_slow = pool.clone();
            let cfg_slow = config.clone();
            let root_slow = root.path().to_path_buf();
            let secrets_slow = Arc::clone(&secrets);
            let key_slow = key.clone();
            let state_slow = state.clone();
            let slow_task = tokio::spawn(async move {
                tokio::time::timeout(
                    Duration::from_millis(200),
                    pool_slow.exec_with_connector(
                        &cfg_slow,
                        "slow_hang",
                        RemoteExecRetry::None,
                        || {
                            let root = root_slow.clone();
                            let secrets = Arc::clone(&secrets_slow);
                            let host = cfg_slow.host.clone();
                            let key = key_slow.clone();
                            let state = state_slow.clone();
                            async move {
                                Ok(connect_virtual_exec(&root, &secrets, &host, &key, state).await)
                            }
                        },
                    ),
                )
                .await
            });

            tokio::time::timeout(Duration::from_secs(3), state.first_ready.notified())
                .await
                .unwrap();

            let pool_fast = pool.clone();
            let cfg_fast = config.clone();
            let fast_task = tokio::spawn(async move {
                pool_fast
                    .exec_with_connector(
                        &cfg_fast,
                        "fast_sibling",
                        RemoteExecRetry::None,
                        || async {
                            panic!("sibling should share existing connection");
                        },
                    )
                    .await
            });

            let fast = tokio::time::timeout(Duration::from_secs(3), fast_task)
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            assert_eq!(fast.stdout, b"OK:fast_sibling");

            assert!(slow_task.await.unwrap().is_err());

            let after = tokio::time::timeout(
                Duration::from_secs(3),
                pool.exec_with_connector(&config, "after_drop", RemoteExecRetry::None, || async {
                    panic!("connection should stay reusable after sibling channel drop");
                }),
            )
            .await
            .unwrap()
            .unwrap();
            assert_eq!(after.stdout, b"OK:after_drop");
            assert_eq!(state.connections.load(Ordering::SeqCst), 1);
        });
    }

    #[test]
    fn evicting_busy_connection_waits_for_in_flight_channel_without_blocking_new_callers() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let root = tempfile::tempdir().unwrap();
            let secrets: Arc<dyn SecretStore> = Arc::new(InMemorySecretStore::default());
            let config_a = test_ssh_config("conn-busy");
            let config_b = test_ssh_config("conn-fresh");
            let key = setup_trusted_key(root.path(), &secrets, &[&config_a.host, &config_b.host]);
            let state_a = ConcurrentExecState::default();
            let state_b = ConcurrentExecState::default();
            let pool = RemoteExecSessionPool::new(RemoteExecSessionPoolOptions {
                idle_timeout_ms: 60_000,
                max_cached_sessions: 1,
            });

            let pool_a = pool.clone();
            let cfg_a = config_a.clone();
            let root_a = root.path().to_path_buf();
            let secrets_a = Arc::clone(&secrets);
            let key_a = key.clone();
            let state_a_clone = state_a.clone();
            let in_flight_a = tokio::spawn(async move {
                pool_a
                    .exec_with_connector(&cfg_a, "slow_gated", RemoteExecRetry::None, || {
                        let root = root_a.clone();
                        let secrets = Arc::clone(&secrets_a);
                        let host = cfg_a.host.clone();
                        let key = key_a.clone();
                        let state = state_a_clone.clone();
                        async move {
                            Ok(connect_virtual_exec(&root, &secrets, &host, &key, state).await)
                        }
                    })
                    .await
            });

            tokio::time::timeout(Duration::from_secs(3), state_a.first_ready.notified())
                .await
                .unwrap();

            // Adding another connection when cache size is 1 must skip busy conn-busy
            // without blocking on its in-flight channel.
            let fresh_b =
                tokio::time::timeout(
                    Duration::from_secs(3),
                    pool.exec_with_connector(&config_b, "fast_b", RemoteExecRetry::None, || {
                        let root = root.path().to_path_buf();
                        let secrets = Arc::clone(&secrets);
                        let host = config_b.host.clone();
                        let key = key.clone();
                        let state = state_b.clone();
                        async move {
                            Ok(connect_virtual_exec(&root, &secrets, &host, &key, state).await)
                        }
                    }),
                )
                .await
                .unwrap()
                .unwrap();
            assert_eq!(fresh_b.stdout, b"OK:fast_b");

            // Detached eviction must return immediately and must not interrupt the
            // active channel on conn-busy before it finishes.
            tokio::time::timeout(
                Duration::from_secs(1),
                pool.invalidate_connection_detached(&config_a.connection_id),
            )
            .await
            .unwrap();

            state_a.release_first.notify_waiters();
            let output_a = tokio::time::timeout(Duration::from_secs(3), in_flight_a)
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            assert_eq!(output_a.stdout, b"GATED_OK");
        });
    }
}
