use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{de::DeserializeOwned, Serialize};
use tauri::{AppHandle, Manager};

use crate::app_error::AppError;
use crate::command_library::{
    normalize_command_history_limit, normalize_command_snippet_group,
    validate_command_history_record, validate_command_snippet_input, CommandHistoryEntry,
    CommandHistoryIdRequest, CommandHistoryListRequest, CommandHistoryRecordRequest,
    CommandHistoryScope, CommandSnippet, CommandSnippetIdRequest, CommandSnippetInput,
};
use crate::connections::{
    validate_profile_input, ConnectionAuthKind, ConnectionCredentialMode, ConnectionProfile,
    ConnectionProfileInput, ConnectionProtocol, ConnectionRemoteSystemInfo,
};
use crate::credentials::{validate_credential_input, CredentialProfile, CredentialProfileInput};
use crate::known_hosts::{HostKeyInfo, KnownHostCheck, KnownHostEntry};
use crate::ssh_config::{ResolvedSshConfig, RuntimeCredentialInput};
use crate::storage_migration::StorageMigrator;
use crate::storage_sqlite::{normalize_known_host_host, SqliteStore};
use crate::storage_vault::{
    SecretKind, SecretReference, SecretStore, VaultState, VAULT_FILE_NAME, VAULT_SERVICE,
};
use crate::sync_snapshot::{
    SyncConnectionGroup, SyncConnectionRecord, SyncCredentialRecord, SyncDataDocument,
    SyncSecretEntry, SyncSecretsPlaintext, SYNC_PROTOCOL_VERSION,
};
use crate::tunnels::{
    default_tunnel_rule_name, validate_tunnel_rule_input, TunnelRule, TunnelRuleInput,
};

pub struct StorageRepository {
    connection: Connection,
    secret_store: Arc<dyn SecretStore>,
    db_path: PathBuf,
}

pub struct SyncRepositoryImportStats {
    pub connections: usize,
    pub credentials: usize,
    pub known_hosts: usize,
    pub tunnels: usize,
}

#[derive(Clone, Debug, Serialize)]
pub struct RevealedConnectionSecret {
    pub auth_kind: ConnectionAuthKind,
    pub password: Option<String>,
    pub private_key_passphrase: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct RevealedCredentialSecret {
    pub kind: ConnectionAuthKind,
    pub password: Option<String>,
    pub private_key_passphrase: Option<String>,
}

struct ExistingConnectionMeta {
    created_at: String,
    protocol: ConnectionProtocol,
    is_favorite: bool,
    host: String,
    port: u16,
    username: String,
    last_connected_at: Option<String>,
    remote_os_id: Option<String>,
    remote_os_name: Option<String>,
    remote_os_version: Option<String>,
}

// Each open still owns its SQLite connection. Only the initialization result is
// shared, and the weak reference never keeps a locked vault alive.
#[derive(Default)]
struct DatabaseReadiness {
    schema_cookie: Option<i64>,
    created_at: Option<std::time::SystemTime>,
    migrated_vault: Option<Weak<dyn SecretStore>>,
}

type DatabaseGate = Arc<Mutex<DatabaseReadiness>>;

fn database_gate(path: &Path) -> DatabaseGate {
    static GATES: Mutex<BTreeMap<PathBuf, DatabaseGate>> = Mutex::new(BTreeMap::new());
    let mut gates = GATES.lock().unwrap_or_else(|error| error.into_inner());
    if let Some(gate) = gates.get(path) {
        return Arc::clone(gate);
    }
    // Alternate roots are used by standalone tools and tests. Never evict an
    // in-flight initialization or a root whose vault is still in use.
    gates.retain(|_, gate| {
        Arc::strong_count(gate) > 1
            || gate.try_lock().map_or(true, |ready| {
                ready
                    .migrated_vault
                    .as_ref()
                    .is_some_and(|vault| vault.strong_count() > 0)
            })
    });
    Arc::clone(gates.entry(path.to_path_buf()).or_default())
}

pub(crate) fn open_initialized_database(
    db_path: &Path,
    secrets: Option<&Arc<dyn SecretStore>>,
) -> Result<Connection, AppError> {
    let store = SqliteStore::open(db_path)?;
    let gate = database_gate(db_path);
    // DDL changes SQLite's schema cookie. A restored file can have the same
    // schema, so also check the file creation time where supported.
    let created_at = fs::metadata(db_path).and_then(|file| file.created()).ok();
    let cookie = store.schema_cookie()?;
    let mut ready = gate.lock().unwrap_or_else(|error| error.into_inner());
    if ready.created_at != created_at || ready.schema_cookie != Some(cookie) {
        // Another first opener may have initialized the schema while we waited.
        if ready.created_at != created_at || ready.schema_cookie != Some(store.schema_cookie()?) {
            *ready = DatabaseReadiness::default();
            store.initialize()?;
            ready.schema_cookie = Some(store.schema_cookie()?);
            ready.created_at = created_at;
        }
    }
    let mut connection = store.into_connection();
    if let Some(secrets) = secrets {
        let vault = Arc::downgrade(secrets);
        if !ready
            .migrated_vault
            .as_ref()
            .is_some_and(|previous| previous.ptr_eq(&vault))
        {
            let root = db_path.parent().unwrap_or_else(|| Path::new("."));
            StorageMigrator::new(root.to_path_buf(), Arc::clone(secrets))
                .migrate_on(&mut connection)?;
            ready.migrated_vault = Some(vault);
        }
    }
    Ok(connection)
}

impl StorageRepository {
    pub fn open(
        db_path: impl AsRef<Path>,
        secret_store: Arc<dyn SecretStore>,
    ) -> Result<Self, AppError> {
        let db_path = db_path.as_ref().to_path_buf();
        let connection = open_initialized_database(&db_path, None)?;
        Ok(Self {
            connection,
            secret_store,
            db_path,
        })
    }

    pub fn open_app(app: &AppHandle) -> Result<Self, AppError> {
        let app_data_dir = app.path().app_data_dir().map_err(|error| {
            AppError::new(
                "sqlite_store_path_failed",
                "SQLite 存储路径获取失败。",
                error,
                true,
            )
        })?;
        Self::open_root(app_data_dir, app.state::<VaultState>().secret_store()?)
    }

    pub fn open_root(
        root: impl AsRef<Path>,
        secret_store: Arc<dyn SecretStore>,
    ) -> Result<Self, AppError> {
        let db_path = root.as_ref().join("mxterm.db");
        let connection = open_initialized_database(&db_path, Some(&secret_store))?;
        Ok(Self {
            connection,
            secret_store,
            db_path,
        })
    }
    pub fn root_dir(&self) -> PathBuf {
        self.db_path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."))
    }

    pub fn sync_backup_root(&self) -> PathBuf {
        self.root_dir().join("backups").join("sync").join("latest")
    }

    pub fn create_sync_backup(&self) -> Result<(), AppError> {
        let backup_root = self.sync_backup_root();
        fs::create_dir_all(&backup_root).map_err(sync_snapshot_backup_failed)?;
        if self.db_path.exists() {
            fs::copy(&self.db_path, backup_root.join("mxterm.db"))
                .map_err(sync_snapshot_backup_failed)?;
        }
        let local_vault = self.root_dir().join(VAULT_FILE_NAME);
        if local_vault.exists() {
            fs::copy(local_vault, backup_root.join(VAULT_FILE_NAME))
                .map_err(sync_snapshot_backup_failed)?;
        }
        Ok(())
    }

    pub fn app_setting_get<T: DeserializeOwned>(&self, key: &str) -> Result<Option<T>, AppError> {
        let value_json = self
            .connection
            .query_row(
                "SELECT value_json FROM app_settings WHERE key = ?1",
                params![key],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(sqlite_repository_error)?;
        value_json
            .map(|value| serde_json::from_str(&value).map_err(sqlite_serialize_error))
            .transpose()
    }

    pub fn app_setting_set<T: Serialize>(
        &self,
        key: &str,
        value: &T,
        now: &str,
    ) -> Result<(), AppError> {
        let value_json = serde_json::to_string(value).map_err(sqlite_serialize_error)?;
        self.connection
            .execute(
                "INSERT INTO app_settings(key, value_json, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(key) DO UPDATE SET
                    value_json = excluded.value_json,
                    updated_at = excluded.updated_at",
                params![key, value_json, now],
            )
            .map_err(sqlite_repository_error)?;
        Ok(())
    }

    pub fn secret_set(&self, reference: &SecretReference, secret: &str) -> Result<(), AppError> {
        self.secret_store.set_secret(reference, secret)
    }

    pub fn secret_get(&self, reference: &SecretReference) -> Result<String, AppError> {
        self.secret_store.get_secret(reference)
    }

    pub fn secret_delete(&self, reference: &SecretReference) -> Result<(), AppError> {
        self.secret_store.delete_secret(reference)
    }

    pub fn secret_exists(&self, reference: &SecretReference) -> Result<bool, AppError> {
        match self.secret_store.get_secret(reference) {
            Ok(_) => Ok(true),
            Err(error) if error.code == "secret_missing" => Ok(false),
            Err(error) => Err(error),
        }
    }

    pub(crate) fn sqlite_connection(&self) -> &Connection {
        &self.connection
    }

    pub fn sync_secret_count(&self) -> Result<usize, AppError> {
        let count = self
            .connection
            .query_row(
                "SELECT
                    (SELECT COUNT(*) FROM connections WHERE inline_secret_ref IS NOT NULL AND inline_secret_slot_id IS NOT NULL) +
                    (SELECT COUNT(*) FROM credentials WHERE secret_ref IS NOT NULL AND secret_slot_id IS NOT NULL)",
                [],
                |row| row.get::<_, i64>(0),
            )
            .map_err(sqlite_repository_error)?;
        Ok(count.max(0) as usize)
    }
    pub fn export_sync_data(&self) -> Result<SyncDataDocument, AppError> {
        Ok(SyncDataDocument {
            version: SYNC_PROTOCOL_VERSION,
            connection_groups: self.export_sync_groups()?,
            credentials: self.export_sync_credentials()?,
            connections: self.export_sync_connections()?,
            known_hosts: self.export_sync_known_hosts()?,
            tunnels: self.tunnel_list()?,
            settings: self.export_sync_settings()?,
        })
    }

    pub fn export_sync_secrets(&self) -> Result<Vec<SyncSecretEntry>, AppError> {
        let mut rows = Vec::new();
        {
            let mut statement = self
                .connection
                .prepare(
                    "SELECT inline_secret_ref, inline_secret_slot_id, inline_auth_kind, updated_at
                       FROM connections
                      WHERE inline_secret_ref IS NOT NULL AND inline_secret_slot_id IS NOT NULL",
                )
                .map_err(sqlite_repository_error)?;
            let items = statement
                .query_map([], |row| {
                    let account: String = row.get(0)?;
                    let slot_id: String = row.get(1)?;
                    let auth_kind: Option<String> = row.get(2)?;
                    let updated_at: String = row.get(3)?;
                    Ok((account, slot_id, auth_kind, updated_at, true))
                })
                .map_err(sqlite_repository_error)?;
            for item in items {
                rows.push(item.map_err(sqlite_repository_error)?);
            }
        }
        {
            let mut statement = self
                .connection
                .prepare(
                    "SELECT secret_ref, secret_slot_id, kind, updated_at
                       FROM credentials
                      WHERE secret_ref IS NOT NULL AND secret_slot_id IS NOT NULL",
                )
                .map_err(sqlite_repository_error)?;
            let items = statement
                .query_map([], |row| {
                    let account: String = row.get(0)?;
                    let slot_id: String = row.get(1)?;
                    let kind: String = row.get(2)?;
                    let updated_at: String = row.get(3)?;
                    Ok((account, slot_id, Some(kind), updated_at, false))
                })
                .map_err(sqlite_repository_error)?;
            for item in items {
                rows.push(item.map_err(sqlite_repository_error)?);
            }
        }

        rows.into_iter()
            .map(|(account, slot_id, kind, updated_at, inline)| {
                let secret_kind = sync_secret_kind_from_db(kind.as_deref(), inline)?;
                let reference = SecretReference {
                    service: VAULT_SERVICE,
                    account,
                    slot_id: slot_id.clone(),
                    kind: secret_kind,
                };
                Ok(SyncSecretEntry {
                    slot_id,
                    kind: sync_secret_kind_label(secret_kind).to_string(),
                    value: self.secret_store.get_secret(&reference)?,
                    updated_at,
                })
            })
            .collect()
    }

    pub fn import_sync_secrets(&self, plaintext: &SyncSecretsPlaintext) -> Result<(), AppError> {
        for secret in &plaintext.secrets {
            let reference = SecretReference {
                service: VAULT_SERVICE,
                account: secret.slot_id.clone(),
                slot_id: secret.slot_id.clone(),
                kind: sync_secret_kind_from_label(&secret.kind)?,
            };
            self.secret_store.set_secret(&reference, &secret.value)?;
        }
        Ok(())
    }

    pub fn replace_sync_data(
        &mut self,
        data: &SyncDataDocument,
        restore_secret_refs: bool,
    ) -> Result<SyncRepositoryImportStats, AppError> {
        let result = self.replace_sync_data_inner(data, restore_secret_refs);
        if let Err(error) = result {
            let _ = self.connection.execute_batch("ROLLBACK;");
            return Err(AppError::new(
                "sync_snapshot_import_failed",
                "同步快照导入失败，本地数据未替换。",
                error.raw_message,
                true,
            ));
        }
        // The import replaces secret references without changing SQLite's schema.
        database_gate(&self.db_path)
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .migrated_vault = None;
        result
    }

    fn replace_sync_data_inner(
        &mut self,
        data: &SyncDataDocument,
        restore_secret_refs: bool,
    ) -> Result<SyncRepositoryImportStats, AppError> {
        self.connection
            .execute_batch("BEGIN IMMEDIATE;")
            .map_err(sqlite_repository_error)?;
        self.connection
            .execute_batch(
                "DELETE FROM tunnels;
                 DELETE FROM connections;
                 DELETE FROM credentials;
                 DELETE FROM connection_groups;
                 DELETE FROM known_hosts;
                 DELETE FROM app_settings;",
            )
            .map_err(sqlite_repository_error)?;

        for group in &data.connection_groups {
            self.connection
                .execute(
                    "INSERT INTO connection_groups(id, name, sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        group.id,
                        group.name,
                        group.sort_order,
                        group.created_at,
                        group.updated_at,
                    ],
                )
                .map_err(sqlite_repository_error)?;
        }

        for credential in &data.credentials {
            let secret_ref = if restore_secret_refs {
                credential.secret_slot_id.clone()
            } else {
                None
            };
            self.connection
                .execute(
                    "INSERT INTO credentials(
                        id, name, username, kind, secret_ref, secret_slot_id,
                        private_key_path, notes, created_at, updated_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                    params![
                        credential.id,
                        credential.name,
                        credential.username,
                        enum_value(&credential.kind)?,
                        secret_ref,
                        credential.secret_slot_id,
                        credential.private_key_path,
                        credential.notes,
                        credential.created_at,
                        credential.updated_at,
                    ],
                )
                .map_err(sqlite_repository_error)?;
        }

        for connection in &data.connections {
            let inline_secret_ref = if restore_secret_refs {
                connection.inline_secret_slot_id.clone()
            } else {
                None
            };
            let proxy_json =
                serde_json::to_string(&connection.proxy).map_err(sqlite_serialize_error)?;
            let jump_json =
                serde_json::to_string(&connection.jump).map_err(sqlite_serialize_error)?;
            let advanced_json =
                serde_json::to_string(&connection.advanced).map_err(sqlite_serialize_error)?;
            let rdp_json = connection
                .rdp
                .as_ref()
                .map(serde_json::to_string)
                .transpose()
                .map_err(sqlite_serialize_error)?;
            let vnc_json = connection
                .vnc
                .as_ref()
                .map(serde_json::to_string)
                .transpose()
                .map_err(sqlite_serialize_error)?;
            let telnet_json = connection
                .telnet
                .as_ref()
                .map(serde_json::to_string)
                .transpose()
                .map_err(sqlite_serialize_error)?;
            let serial_json = connection
                .serial
                .as_ref()
                .map(serde_json::to_string)
                .transpose()
                .map_err(sqlite_serialize_error)?;
            self.connection
                .execute(
                    "INSERT INTO connections(
                        id, name, protocol, group_id, host, port, username, credential_mode, credential_id,
                        inline_auth_kind, inline_secret_ref, inline_secret_slot_id,
                        inline_private_key_path, prompt_auth_kind, proxy_json, jump_json,
                        advanced_json, rdp_json, vnc_json, telnet_json, serial_json, notes, is_favorite, last_connected_at, remote_os_id,
                        remote_os_name, remote_os_version, created_at, updated_at, uulan_json
                    ) VALUES (
                        ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12,
                        ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30
                    )",
                    params![
                        connection.id,
                        connection.name,
                        enum_value(&connection.protocol)?,
                        connection.group_id,
                        connection.host,
                        connection.port,
                        connection.username,
                        enum_value(&connection.credential_mode)?,
                        connection.credential_id,
                        optional_enum_value(&connection.inline_auth_kind)?,
                        inline_secret_ref,
                        connection.inline_secret_slot_id,
                        connection.inline_private_key_path,
                        optional_enum_value(&connection.prompt_auth_kind)?,
                        proxy_json,
                        jump_json,
                        advanced_json,
                        rdp_json,
                        vnc_json,
                        telnet_json,
                        serial_json,
                        connection.notes,
                        if connection.is_favorite { 1 } else { 0 },
                        connection.last_connected_at,
                        connection.remote_os_id,
                        connection.remote_os_name,
                        connection.remote_os_version,
                        connection.created_at,
                        connection.updated_at,
                        connection.uulan.as_ref().and_then(Option::as_ref).map(serde_json::to_string).transpose().map_err(sqlite_serialize_error)?,
                    ],
                )
                .map_err(sqlite_repository_error)?;
        }

        for entry in &data.known_hosts {
            self.connection
                .execute(
                    "INSERT INTO known_hosts(
                        host, port, key_algorithm, fingerprint_sha256, public_key,
                        first_trusted_at, last_seen_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        normalize_known_host_host(&entry.host),
                        entry.port,
                        entry.key_algorithm,
                        entry.fingerprint_sha256,
                        entry.public_key,
                        entry.trusted_at,
                        entry.updated_at,
                    ],
                )
                .map_err(sqlite_repository_error)?;
        }

        for tunnel in &data.tunnels {
            self.connection
                .execute(
                    "INSERT INTO tunnels(
                        id, name, kind, connection_id, local_host, local_port,
                        remote_host, remote_port, auto_start, created_at, updated_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                    params![
                        tunnel.id,
                        tunnel.name,
                        enum_value(&tunnel.kind)?,
                        tunnel.connection_id,
                        tunnel.local_host,
                        tunnel.local_port,
                        tunnel.remote_host,
                        tunnel.remote_port,
                        if tunnel.auto_start { 1 } else { 0 },
                        tunnel.created_at,
                        tunnel.updated_at,
                    ],
                )
                .map_err(sqlite_repository_error)?;
        }

        for (key, value) in &data.settings {
            self.connection
                .execute(
                    "INSERT INTO app_settings(key, value_json, updated_at) VALUES (?1, ?2, ?3)",
                    params![key, value.to_string(), current_timestamp()],
                )
                .map_err(sqlite_repository_error)?;
        }

        self.connection
            .execute_batch("COMMIT;")
            .map_err(sqlite_repository_error)?;
        Ok(SyncRepositoryImportStats {
            connections: data.connections.len(),
            credentials: data.credentials.len(),
            known_hosts: data.known_hosts.len(),
            tunnels: data.tunnels.len(),
        })
    }

    fn export_sync_groups(&self) -> Result<Vec<SyncConnectionGroup>, AppError> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT id, name, sort_order, created_at, updated_at
                   FROM connection_groups ORDER BY sort_order ASC, created_at ASC, name ASC",
            )
            .map_err(sqlite_repository_error)?;
        let rows = statement
            .query_map([], |row| {
                Ok(SyncConnectionGroup {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    sort_order: row.get(2)?,
                    created_at: row.get(3)?,
                    updated_at: row.get(4)?,
                })
            })
            .map_err(sqlite_repository_error)?;
        collect_rows(rows)
    }

    fn export_sync_credentials(&self) -> Result<Vec<SyncCredentialRecord>, AppError> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT id, name, username, kind, secret_slot_id, private_key_path, notes,
                        created_at, updated_at
                   FROM credentials ORDER BY created_at ASC, name ASC",
            )
            .map_err(sqlite_repository_error)?;
        let rows = statement
            .query_map([], |row| {
                let kind: String = row.get(3)?;
                Ok(SyncCredentialRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    username: row.get(2)?,
                    kind: serde_json::from_value(serde_json::Value::String(kind))
                        .map_err(from_serde_row_error)?,
                    secret_slot_id: row.get(4)?,
                    private_key_path: row.get(5)?,
                    notes: row.get(6)?,
                    created_at: row.get(7)?,
                    updated_at: row.get(8)?,
                })
            })
            .map_err(sqlite_repository_error)?;
        collect_rows(rows)
    }

    fn export_sync_connections(&self) -> Result<Vec<SyncConnectionRecord>, AppError> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT id, name, protocol, group_id, host, port, username, credential_mode, credential_id,
                        inline_auth_kind, inline_secret_slot_id, inline_private_key_path,
                        prompt_auth_kind, proxy_json, jump_json, advanced_json, rdp_json, vnc_json,
                        telnet_json, serial_json, notes,
                        is_favorite, last_connected_at, remote_os_id, remote_os_name,
                        remote_os_version, created_at, updated_at, uulan_json
                   FROM connections ORDER BY created_at ASC, name ASC",
            )
            .map_err(sqlite_repository_error)?;
        let rows = statement
            .query_map([], |row| {
                let protocol: String = row.get(2)?;
                let credential_mode: String = row.get(7)?;
                let inline_auth_kind: Option<String> = row.get(9)?;
                let prompt_auth_kind: Option<String> = row.get(12)?;
                let proxy_json: String = row.get(13)?;
                let jump_json: String = row.get(14)?;
                let advanced_json: String = row.get(15)?;
                let rdp_json: Option<String> = row.get(16)?;
                let vnc_json: Option<String> = row.get(17)?;
                let telnet_json: Option<String> = row.get(18)?;
                let serial_json: Option<String> = row.get(19)?;
                let mut proxy: crate::connections::ConnectionProxyConfig =
                    serde_json::from_str(&proxy_json).map_err(from_serde_row_error)?;
                proxy.password = None;
                Ok(SyncConnectionRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    protocol: serde_json::from_value(serde_json::Value::String(protocol))
                        .map_err(from_serde_row_error)?,
                    group_id: row.get(3)?,
                    host: row.get(4)?,
                    port: row.get(5)?,
                    username: row.get(6)?,
                    credential_mode: serde_json::from_value(serde_json::Value::String(
                        credential_mode,
                    ))
                    .map_err(from_serde_row_error)?,
                    credential_id: row.get(8)?,
                    inline_auth_kind: optional_enum_from_string(inline_auth_kind)?,
                    inline_secret_slot_id: row.get(10)?,
                    inline_private_key_path: row.get(11)?,
                    prompt_auth_kind: optional_enum_from_string(prompt_auth_kind)?,
                    proxy,
                    jump: serde_json::from_str(&jump_json).map_err(from_serde_row_error)?,
                    advanced: serde_json::from_str(&advanced_json).map_err(from_serde_row_error)?,
                    rdp: parse_optional_json(rdp_json)?,
                    vnc: parse_optional_json(vnc_json)?,
                    uulan: Some(parse_optional_json(row.get("uulan_json")?)?),
                    telnet: parse_optional_json(telnet_json)?,
                    serial: parse_optional_json(serial_json)?,
                    notes: row.get(20)?,
                    is_favorite: row.get::<_, i64>(21)? != 0,
                    last_connected_at: row.get(22)?,
                    remote_os_id: row.get(23)?,
                    remote_os_name: row.get(24)?,
                    remote_os_version: row.get(25)?,
                    created_at: row.get(26)?,
                    updated_at: row.get(27)?,
                })
            })
            .map_err(sqlite_repository_error)?;
        collect_rows(rows)
    }

    fn export_sync_known_hosts(&self) -> Result<Vec<KnownHostEntry>, AppError> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT host, port, key_algorithm, fingerprint_sha256, public_key,
                        first_trusted_at, last_seen_at
                   FROM known_hosts ORDER BY host ASC, port ASC, key_algorithm ASC",
            )
            .map_err(sqlite_repository_error)?;
        let rows = statement
            .query_map([], |row| {
                let host: String = row.get(0)?;
                let port: u16 = row.get(1)?;
                let key_algorithm: String = row.get(2)?;
                Ok(KnownHostEntry {
                    id: format!("{host}:{port}:{key_algorithm}"),
                    host,
                    port,
                    key_algorithm,
                    fingerprint_sha256: row.get(3)?,
                    public_key: row.get(4)?,
                    trusted_at: row.get(5)?,
                    updated_at: row.get(6)?,
                })
            })
            .map_err(sqlite_repository_error)?;
        collect_rows(rows)
    }

    fn export_sync_settings(&self) -> Result<BTreeMap<String, serde_json::Value>, AppError> {
        let mut statement = self
            .connection
            .prepare("SELECT key, value_json FROM app_settings ORDER BY key ASC")
            .map_err(sqlite_repository_error)?;
        let rows = statement
            .query_map([], |row| {
                let key: String = row.get(0)?;
                let value_json: String = row.get(1)?;
                let value = serde_json::from_str(&value_json).map_err(from_serde_row_error)?;
                Ok((key, value))
            })
            .map_err(sqlite_repository_error)?;
        let mut settings = BTreeMap::new();
        for row in rows {
            let (key, value) = row.map_err(sqlite_repository_error)?;
            settings.insert(key, value);
        }
        Ok(settings)
    }
    pub fn connection_upsert(
        &self,
        input: ConnectionProfileInput,
        now: &str,
    ) -> Result<ConnectionProfile, AppError> {
        let source_connection_id = trim_optional(input.source_connection_id.as_ref());
        let validated = validate_profile_input(&input)?;
        if validated.id.is_some() && source_connection_id.is_some() {
            return Err(AppError::new(
                "connection_duplicate_source_invalid",
                "复制连接请求无效。",
                "id and source_connection_id cannot both be set",
                true,
            ));
        }
        let id = validated
            .id
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let existing = self.existing_connection_meta(&id)?;
        let created_at = existing
            .as_ref()
            .map(|item| item.created_at.clone())
            .unwrap_or_else(|| now.to_string());
        let is_favorite = input
            .is_favorite
            .unwrap_or_else(|| existing.as_ref().is_some_and(|item| item.is_favorite));
        let last_connected_at = trim_optional(input.last_connected_at.as_ref()).or_else(|| {
            existing
                .as_ref()
                .and_then(|item| item.last_connected_at.clone())
        });
        let target_unchanged = existing.as_ref().is_some_and(|item| {
            item.protocol == validated.protocol
                && item.host == validated.host
                && item.port == validated.port
                && item.username == validated.username
        });
        let remote_os_id = trim_optional(input.remote_os_id.as_ref()).or_else(|| {
            target_unchanged
                .then(|| existing.as_ref().and_then(|item| item.remote_os_id.clone()))
                .flatten()
        });
        let remote_os_name = trim_optional(input.remote_os_name.as_ref()).or_else(|| {
            target_unchanged
                .then(|| {
                    existing
                        .as_ref()
                        .and_then(|item| item.remote_os_name.clone())
                })
                .flatten()
        });
        let remote_os_version = trim_optional(input.remote_os_version.as_ref()).or_else(|| {
            target_unchanged
                .then(|| {
                    existing
                        .as_ref()
                        .and_then(|item| item.remote_os_version.clone())
                })
                .flatten()
        });
        let group_id = match validated.group.as_deref() {
            Some(group) => Some(self.ensure_group(group, now)?),
            None => None,
        };

        let existing_stored_connection = self.stored_connection_optional(&id)?;
        let duplicate_source = source_connection_id
            .as_deref()
            .map(|source_id| self.stored_connection(source_id))
            .transpose()?;
        let (inline_secret_ref, inline_secret_slot_id) = self.prepare_inline_secret(
            &id,
            &validated,
            existing_stored_connection.as_ref(),
            duplicate_source.as_ref(),
        )?;

        let proxy_json = serde_json::to_string(&validated.proxy).map_err(sqlite_serialize_error)?;
        let jump_json = serde_json::to_string(&validated.jump).map_err(sqlite_serialize_error)?;
        let advanced_json =
            serde_json::to_string(&validated.advanced).map_err(sqlite_serialize_error)?;
        let rdp_json = validated
            .rdp
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(sqlite_serialize_error)?;
        let vnc_json = validated
            .vnc
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(sqlite_serialize_error)?;
        let telnet_json = validated
            .telnet
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(sqlite_serialize_error)?;
        let serial_json = validated
            .serial
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(sqlite_serialize_error)?;

        self.connection
            .execute(
                "INSERT INTO connections(
                    id, name, protocol, group_id, host, port, username, credential_mode, credential_id,
                    inline_auth_kind, inline_secret_ref, inline_secret_slot_id,
                    inline_private_key_path, prompt_auth_kind, proxy_json, jump_json,
                    advanced_json, rdp_json, vnc_json, telnet_json, serial_json, notes, is_favorite, last_connected_at, remote_os_id,
                    remote_os_name, remote_os_version, created_at, updated_at, uulan_json
                ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12,
                    ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30
                )
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    protocol = excluded.protocol,
                    group_id = excluded.group_id,
                    host = excluded.host,
                    port = excluded.port,
                    username = excluded.username,
                    credential_mode = excluded.credential_mode,
                    credential_id = excluded.credential_id,
                    inline_auth_kind = excluded.inline_auth_kind,
                    inline_secret_ref = excluded.inline_secret_ref,
                    inline_secret_slot_id = excluded.inline_secret_slot_id,
                    inline_private_key_path = excluded.inline_private_key_path,
                    prompt_auth_kind = excluded.prompt_auth_kind,
                    proxy_json = excluded.proxy_json,
                    jump_json = excluded.jump_json,
                    advanced_json = excluded.advanced_json,
                    rdp_json = excluded.rdp_json,
                    vnc_json = excluded.vnc_json,
                    uulan_json = excluded.uulan_json,
                    telnet_json = excluded.telnet_json,
                    serial_json = excluded.serial_json,
                    notes = excluded.notes,
                    is_favorite = excluded.is_favorite,
                    last_connected_at = excluded.last_connected_at,
                    remote_os_id = excluded.remote_os_id,
                    remote_os_name = excluded.remote_os_name,
                    remote_os_version = excluded.remote_os_version,
                    updated_at = excluded.updated_at",
                params![
                    id,
                    validated.name,
                    enum_value(&validated.protocol)?,
                    group_id,
                    validated.host,
                    validated.port,
                    validated.username,
                    serde_json::to_value(&validated.credential_mode)
                        .map_err(sqlite_serialize_error)?
                        .as_str()
                        .unwrap_or("inline"),
                    validated.credential_id,
                    optional_enum_value(&validated.inline_auth_kind)?,
                    inline_secret_ref,
                    inline_secret_slot_id,
                    validated.inline_private_key_path,
                    optional_enum_value(&validated.prompt_auth_kind)?,
                    proxy_json,
                    jump_json,
                    advanced_json,
                    rdp_json,
                    vnc_json,
                    telnet_json,
                    serial_json,
                    validated.notes,
                    if is_favorite { 1 } else { 0 },
                    last_connected_at,
                    remote_os_id,
                    remote_os_name,
                    remote_os_version,
                    created_at,
                    now,
                    validated.uulan.as_ref().map(serde_json::to_string).transpose().map_err(sqlite_serialize_error)?,
                ],
            )
            .map_err(sqlite_repository_error)?;

        self.connection_get(&id)?.ok_or_else(|| {
            AppError::new(
                "connection_missing",
                "连接不存在。",
                format!("connection_id={id}"),
                false,
            )
        })
    }

    pub fn connection_list(&self) -> Result<Vec<ConnectionProfile>, AppError> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT c.id, c.name, c.protocol, g.name, c.host, c.port, c.username,
                        c.credential_mode, c.credential_id, c.inline_auth_kind,
                        c.inline_private_key_path, c.prompt_auth_kind, c.proxy_json,
                        c.jump_json, c.advanced_json, c.rdp_json, c.vnc_json, c.telnet_json,
                        c.serial_json, c.notes, c.is_favorite,
                        c.last_connected_at, c.remote_os_id, c.remote_os_name,
                        c.remote_os_version, c.created_at, c.updated_at, c.uulan_json
                   FROM connections c
                   LEFT JOIN connection_groups g ON g.id = c.group_id
                  ORDER BY c.created_at ASC, c.name ASC",
            )
            .map_err(sqlite_repository_error)?;
        let rows = statement
            .query_map([], row_to_connection_profile)
            .map_err(sqlite_repository_error)?;
        collect_rows(rows)
    }

    #[cfg(windows)]
    pub(crate) fn uulan_endpoints(&self) -> Result<Vec<(String, u16)>, AppError> {
        let mut statement = self
            .connection
            .prepare("SELECT DISTINCT host, port FROM connections WHERE protocol = ?1")
            .map_err(sqlite_repository_error)?;
        let rows = statement
            .query_map(params![enum_value(&ConnectionProtocol::Uulan)?], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .map_err(sqlite_repository_error)?;
        collect_rows(rows)
    }

    pub fn connection_delete(&self, id: &str) -> Result<(), AppError> {
        let (_profile, inline_secret_ref) = self.stored_connection(id)?;
        let changed = self
            .connection
            .execute("DELETE FROM connections WHERE id = ?1", params![id])
            .map_err(sqlite_repository_error)?;
        if changed == 0 {
            return Err(AppError::new(
                "connection_missing",
                "连接不存在。",
                format!("connection_id={id}"),
                false,
            ));
        }
        if let Some(reference) = inline_secret_ref {
            self.secret_store.delete_secret(&reference)?;
        }
        Ok(())
    }

    pub fn connection_set_favorite(
        &self,
        id: &str,
        is_favorite: bool,
        now: &str,
    ) -> Result<ConnectionProfile, AppError> {
        let changed = self
            .connection
            .execute(
                "UPDATE connections SET is_favorite = ?1, updated_at = ?2 WHERE id = ?3",
                params![if is_favorite { 1 } else { 0 }, now, id],
            )
            .map_err(sqlite_repository_error)?;
        if changed == 0 {
            return Err(AppError::new(
                "connection_missing",
                "连接不存在。",
                format!("connection_id={id}"),
                false,
            ));
        }
        self.connection_get(id)?.ok_or_else(|| {
            AppError::new(
                "connection_missing",
                "连接不存在。",
                format!("connection_id={id}"),
                false,
            )
        })
    }

    pub fn connection_mark_connected(
        &self,
        id: &str,
        now: &str,
    ) -> Result<ConnectionProfile, AppError> {
        let changed = self
            .connection
            .execute(
                "UPDATE connections SET last_connected_at = ?1 WHERE id = ?2",
                params![now, id],
            )
            .map_err(sqlite_repository_error)?;
        if changed == 0 {
            return Err(AppError::new(
                "connection_missing",
                "连接不存在。",
                format!("connection_id={id}"),
                false,
            ));
        }
        self.connection_get(id)?.ok_or_else(|| {
            AppError::new(
                "connection_missing",
                "连接不存在。",
                format!("connection_id={id}"),
                false,
            )
        })
    }

    pub fn connection_update_remote_system(
        &self,
        id: &str,
        system: ConnectionRemoteSystemInfo,
        now: &str,
    ) -> Result<ConnectionProfile, AppError> {
        let changed = self
            .connection
            .execute(
                "UPDATE connections
                    SET remote_os_id = ?1, remote_os_name = ?2, remote_os_version = ?3,
                        updated_at = ?4
                  WHERE id = ?5",
                params![system.os_id, system.os_name, system.os_version, now, id],
            )
            .map_err(sqlite_repository_error)?;
        if changed == 0 {
            return Err(AppError::new(
                "connection_missing",
                "连接不存在。",
                format!("connection_id={id}"),
                false,
            ));
        }
        self.connection_get(id)?.ok_or_else(|| {
            AppError::new(
                "connection_missing",
                "连接不存在。",
                format!("connection_id={id}"),
                false,
            )
        })
    }
    pub fn connection_get(&self, id: &str) -> Result<Option<ConnectionProfile>, AppError> {
        self.connection
            .query_row(
                "SELECT c.id, c.name, c.protocol, g.name, c.host, c.port, c.username,
                        c.credential_mode, c.credential_id, c.inline_auth_kind,
                        c.inline_private_key_path, c.prompt_auth_kind, c.proxy_json,
                        c.jump_json, c.advanced_json, c.rdp_json, c.vnc_json, c.telnet_json,
                        c.serial_json, c.notes, c.is_favorite,
                        c.last_connected_at, c.remote_os_id, c.remote_os_name,
                        c.remote_os_version, c.created_at, c.updated_at, c.uulan_json
                   FROM connections c
                   LEFT JOIN connection_groups g ON g.id = c.group_id
                  WHERE c.id = ?1",
                params![id],
                row_to_connection_profile,
            )
            .optional()
            .map_err(sqlite_repository_error)
    }

    pub fn connection_reveal_inline_secret(
        &self,
        id: &str,
    ) -> Result<RevealedConnectionSecret, AppError> {
        let (profile, inline_secret_ref) = self.stored_connection(id)?;
        if profile.credential_mode != ConnectionCredentialMode::Inline {
            return Err(AppError::new(
                "connection_inline_secret_unavailable",
                "该连接未使用内置凭据。",
                format!(
                    "connection_id={id}, credential_mode={:?}",
                    profile.credential_mode
                ),
                true,
            ));
        }
        let auth_kind = profile.inline_auth_kind.ok_or_else(|| {
            AppError::new(
                "connection_inline_secret_unavailable",
                "该连接未使用内置凭据。",
                format!("connection_id={id}, inline_auth_kind is missing"),
                true,
            )
        })?;
        match auth_kind {
            ConnectionAuthKind::Password => {
                let reference = inline_secret_ref.ok_or_else(|| {
                    AppError::new(
                        "secret_missing",
                        "加密保险库中不存在该凭据。",
                        format!("connection_id={id}"),
                        true,
                    )
                })?;
                Ok(RevealedConnectionSecret {
                    auth_kind,
                    password: Some(self.secret_store.get_secret(&reference)?),
                    private_key_passphrase: None,
                })
            }
            ConnectionAuthKind::PrivateKey => {
                let private_key_passphrase = inline_secret_ref
                    .as_ref()
                    .map(|reference| self.secret_store.get_secret(reference))
                    .transpose()?;
                Ok(RevealedConnectionSecret {
                    auth_kind,
                    password: None,
                    private_key_passphrase,
                })
            }
        }
    }

    pub fn credential_upsert(
        &self,
        input: CredentialProfileInput,
        now: &str,
    ) -> Result<CredentialProfile, AppError> {
        let validated = validate_credential_input(&input)?;
        let id = validated
            .id
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let created_at = self
            .connection
            .query_row(
                "SELECT created_at FROM credentials WHERE id = ?1",
                params![id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(sqlite_repository_error)?
            .unwrap_or_else(|| now.to_string());

        let existing_stored_credential = self.stored_credential_optional(&id)?;
        let (secret_ref, secret_slot_id) = match validated.kind {
            ConnectionAuthKind::Password => {
                let reference = SecretReference::credential(&id, SecretKind::Password);
                match validated.password.as_deref() {
                    Some(password) => {
                        self.secret_store.set_secret(&reference, password)?;
                        (Some(reference.account), Some(reference.slot_id))
                    }
                    None if !validated.password_touched => preserve_credential_secret(
                        existing_stored_credential.as_ref(),
                        &ConnectionAuthKind::Password,
                    )?,
                    None => {
                        return Err(AppError::new(
                            "credential_password_missing",
                            "请填写账号密码。",
                            "credential password is empty",
                            true,
                        ));
                    }
                }
            }
            ConnectionAuthKind::PrivateKey => match validated.private_key_passphrase.as_deref() {
                Some(passphrase) => {
                    let reference =
                        SecretReference::credential(&id, SecretKind::PrivateKeyPassphrase);
                    self.secret_store.set_secret(&reference, passphrase)?;
                    (Some(reference.account), Some(reference.slot_id))
                }
                None if !validated.private_key_passphrase_touched => preserve_credential_secret(
                    existing_stored_credential.as_ref(),
                    &ConnectionAuthKind::PrivateKey,
                )?,
                None => (None, None),
            },
        };
        let kind = enum_value(&validated.kind)?;

        self.connection
            .execute(
                "INSERT INTO credentials(
                    id, name, username, kind, secret_ref, secret_slot_id,
                    private_key_path, notes, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    username = excluded.username,
                    kind = excluded.kind,
                    secret_ref = excluded.secret_ref,
                    secret_slot_id = excluded.secret_slot_id,
                    private_key_path = excluded.private_key_path,
                    notes = excluded.notes,
                    updated_at = excluded.updated_at",
                params![
                    id,
                    validated.name,
                    validated.username,
                    kind,
                    secret_ref,
                    secret_slot_id,
                    validated.private_key_path,
                    validated.notes,
                    created_at,
                    now,
                ],
            )
            .map_err(sqlite_repository_error)?;

        self.credential_get(&id)?.ok_or_else(|| {
            AppError::new(
                "credential_missing",
                "凭据不存在。",
                format!("credential_id={id}"),
                false,
            )
        })
    }

    pub fn credential_get(&self, id: &str) -> Result<Option<CredentialProfile>, AppError> {
        self.connection
            .query_row(
                "SELECT id, name, username, kind, private_key_path, notes, created_at, updated_at
                   FROM credentials WHERE id = ?1",
                params![id],
                row_to_credential_profile,
            )
            .optional()
            .map_err(sqlite_repository_error)
    }

    pub fn credential_reveal_secret(&self, id: &str) -> Result<RevealedCredentialSecret, AppError> {
        let (credential, secret_ref) = self.stored_credential(id)?;
        match credential.kind {
            ConnectionAuthKind::Password => {
                let reference = secret_ref.ok_or_else(|| {
                    AppError::new(
                        "secret_missing",
                        "加密保险库中不存在该凭据。",
                        format!("credential_id={id}"),
                        true,
                    )
                })?;
                Ok(RevealedCredentialSecret {
                    kind: credential.kind,
                    password: Some(self.secret_store.get_secret(&reference)?),
                    private_key_passphrase: None,
                })
            }
            ConnectionAuthKind::PrivateKey => {
                let private_key_passphrase = secret_ref
                    .as_ref()
                    .map(|reference| self.secret_store.get_secret(reference))
                    .transpose()?;
                Ok(RevealedCredentialSecret {
                    kind: credential.kind,
                    password: None,
                    private_key_passphrase,
                })
            }
        }
    }

    pub fn credential_list(&self) -> Result<Vec<CredentialProfile>, AppError> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT id, name, username, kind, private_key_path, notes, created_at, updated_at
                   FROM credentials ORDER BY created_at ASC, name ASC",
            )
            .map_err(sqlite_repository_error)?;
        let rows = statement
            .query_map([], row_to_credential_profile)
            .map_err(sqlite_repository_error)?;
        collect_rows(rows)
    }

    pub fn credential_delete(&self, id: &str) -> Result<(), AppError> {
        let references = self
            .connection
            .prepare("SELECT name FROM connections WHERE credential_id = ?1")
            .and_then(|mut statement| {
                let rows = statement.query_map(params![id], |row| row.get::<_, String>(0))?;
                rows.collect::<Result<Vec<_>, _>>()
            })
            .map_err(sqlite_repository_error)?;
        if !references.is_empty() {
            return Err(AppError::new(
                "credential_in_use",
                "该凭据正在被连接使用，请先修改连接。",
                references.join(", "),
                true,
            ));
        }

        let (_credential, secret_ref) = self.stored_credential(id)?;
        let changed = self
            .connection
            .execute("DELETE FROM credentials WHERE id = ?1", params![id])
            .map_err(sqlite_repository_error)?;
        if changed == 0 {
            return Err(AppError::new(
                "credential_missing",
                "凭据不存在。",
                format!("credential_id={id}"),
                false,
            ));
        }
        if let Some(reference) = secret_ref {
            self.secret_store.delete_secret(&reference)?;
        }
        Ok(())
    }
    pub fn resolve_saved_connection(
        &self,
        connection_id: &str,
        prompt: Option<RuntimeCredentialInput>,
    ) -> Result<ResolvedSshConfig, AppError> {
        let (mut profile, inline_secret_ref) = self.stored_connection(connection_id)?;
        ensure_ssh_profile(&profile)?;
        match profile.credential_mode {
            ConnectionCredentialMode::Inline => match profile.inline_auth_kind {
                Some(ConnectionAuthKind::Password) => {
                    let reference = inline_secret_ref.ok_or_else(|| {
                        AppError::new(
                            "secret_missing",
                            "系统凭据不存在。",
                            format!("connection_id={}", profile.id),
                            true,
                        )
                    })?;
                    profile.inline_password = Some(self.secret_store.get_secret(&reference)?);
                }
                Some(ConnectionAuthKind::PrivateKey) => {
                    profile.inline_private_key_passphrase = inline_secret_ref
                        .as_ref()
                        .map(|reference| self.secret_store.get_secret(reference))
                        .transpose()?;
                }
                None => {}
            },
            _ => {}
        }
        self.resolve_profile(profile, prompt)
    }

    pub fn resolve_rdp_connection_secret(
        &self,
        connection_id: &str,
    ) -> Result<Option<String>, AppError> {
        let (profile, inline_secret_ref) = self.stored_connection(connection_id)?;
        if profile.protocol != ConnectionProtocol::Rdp {
            return Err(connection_protocol_unsupported(
                connection_id,
                &profile.protocol,
            ));
        }

        match profile.credential_mode {
            ConnectionCredentialMode::Prompt => Ok(None),
            ConnectionCredentialMode::Inline => match profile.inline_auth_kind {
                Some(ConnectionAuthKind::Password) => {
                    let reference = inline_secret_ref.ok_or_else(|| {
                        AppError::new(
                            "secret_missing",
                            "系统凭据不存在。",
                            format!("connection_id={}", profile.id),
                            true,
                        )
                    })?;
                    Ok(Some(self.secret_store.get_secret(&reference)?))
                }
                Some(ConnectionAuthKind::PrivateKey) => Err(AppError::new(
                    "rdp_credential_kind_unsupported",
                    "RDP 连接不支持私钥凭据。",
                    format!("connection_id={}", profile.id),
                    true,
                )),
                None => Ok(None),
            },
            ConnectionCredentialMode::Saved => {
                let credential_id = profile.credential_id.as_deref().ok_or_else(|| {
                    AppError::new(
                        "connection_credential_missing",
                        "连接缺少保存的凭据。",
                        format!("connection_id={}", profile.id),
                        true,
                    )
                })?;
                let (credential, secret_ref) = self.stored_credential(credential_id)?;
                if credential.kind != ConnectionAuthKind::Password {
                    return Err(AppError::new(
                        "rdp_credential_kind_unsupported",
                        "RDP 连接仅支持保存的密码凭据。",
                        format!("credential_id={credential_id}, kind={:?}", credential.kind),
                        true,
                    ));
                }
                let reference = secret_ref.ok_or_else(|| {
                    AppError::new(
                        "secret_missing",
                        "系统凭据不存在。",
                        format!("credential_id={credential_id}"),
                        true,
                    )
                })?;
                Ok(Some(self.secret_store.get_secret(&reference)?))
            }
        }
    }

    pub fn resolve_viewer_password(
        &self,
        expected: &ConnectionProfile,
    ) -> Result<Option<String>, AppError> {
        let connection_id = &expected.id;
        let (profile, inline_secret_ref) = self.stored_connection(connection_id)?;
        if profile.protocol != expected.protocol
            || profile.host != expected.host
            || profile.port != expected.port
        {
            return Err(AppError::new(
                "viewer_endpoint_changed",
                "连接目标已更改，请重新打开。",
                "viewer endpoint changed",
                true,
            ));
        }
        let unsupported = if profile.protocol == ConnectionProtocol::Uulan {
            "uulan_credential_kind_unsupported"
        } else {
            "vnc_credential_kind_unsupported"
        };
        if !matches!(
            profile.protocol,
            ConnectionProtocol::Vnc | ConnectionProtocol::Uulan
        ) {
            return Err(connection_protocol_unsupported(
                connection_id,
                &profile.protocol,
            ));
        }

        match profile.credential_mode {
            ConnectionCredentialMode::Prompt => Ok(None),
            ConnectionCredentialMode::Inline => match profile.inline_auth_kind {
                Some(ConnectionAuthKind::Password) => {
                    let reference = inline_secret_ref.ok_or_else(|| {
                        AppError::new(
                            "secret_missing",
                            "系统凭据不存在。",
                            format!("connection_id={}", profile.id),
                            true,
                        )
                    })?;
                    Ok(Some(self.secret_store.get_secret(&reference)?))
                }
                Some(ConnectionAuthKind::PrivateKey) => Err(AppError::new(
                    unsupported,
                    "远程桌面连接不支持私钥凭据。",
                    format!("connection_id={}", profile.id),
                    true,
                )),
                None => Ok(None),
            },
            ConnectionCredentialMode::Saved => {
                let credential_id = profile.credential_id.as_deref().ok_or_else(|| {
                    AppError::new(
                        "connection_credential_missing",
                        "连接缺少保存的凭据。",
                        format!("connection_id={}", profile.id),
                        true,
                    )
                })?;
                let (credential, secret_ref) = self.stored_credential(credential_id)?;
                if credential.kind != ConnectionAuthKind::Password {
                    return Err(AppError::new(
                        unsupported,
                        "远程桌面连接仅支持保存的密码凭据。",
                        format!("credential_id={credential_id}, kind={:?}", credential.kind),
                        true,
                    ));
                }
                let reference = secret_ref.ok_or_else(|| {
                    AppError::new(
                        "secret_missing",
                        "系统凭据不存在。",
                        format!("credential_id={credential_id}"),
                        true,
                    )
                })?;
                Ok(Some(self.secret_store.get_secret(&reference)?))
            }
        }
    }

    pub fn resolve_transient_connection(
        &self,
        input: ConnectionProfileInput,
    ) -> Result<ResolvedSshConfig, AppError> {
        let source_connection_id = trim_optional(input.source_connection_id.as_ref());
        let validated = validate_profile_input(&input)?;
        if validated.protocol != ConnectionProtocol::Ssh {
            return Err(connection_protocol_unsupported(
                validated
                    .id
                    .as_deref()
                    .unwrap_or("__transient_connection_test__"),
                &validated.protocol,
            ));
        }
        let preserved_inline_connection_id = validated.id.clone().or(source_connection_id);
        let inline_password_touched = validated.inline_password_touched;
        let inline_private_key_passphrase_touched = validated.inline_private_key_passphrase_touched;
        let mut profile = ConnectionProfile {
            id: "__transient_connection_test__".to_string(),
            name: validated.name,
            protocol: validated.protocol,
            group: validated.group,
            host: validated.host,
            port: validated.port,
            username: validated.username,
            credential_mode: validated.credential_mode,
            credential_id: validated.credential_id,
            inline_auth_kind: validated.inline_auth_kind,
            inline_password: validated.inline_password,
            inline_private_key_path: validated.inline_private_key_path,
            inline_private_key_passphrase: validated.inline_private_key_passphrase,
            prompt_auth_kind: validated.prompt_auth_kind,
            proxy: validated.proxy,
            jump: validated.jump,
            advanced: validated.advanced,
            rdp: validated.rdp,
            vnc: validated.vnc,
            uulan: validated.uulan,
            telnet: validated.telnet,
            serial: validated.serial,
            notes: validated.notes,
            is_favorite: false,
            last_connected_at: None,
            remote_os_id: None,
            remote_os_name: None,
            remote_os_version: None,
            created_at: String::new(),
            updated_at: String::new(),
            auth_kind: None,
            password: None,
            private_key_path: None,
            private_key_passphrase: None,
        };
        self.apply_transient_preserved_inline_secret(
            &mut profile,
            preserved_inline_connection_id.as_deref(),
            inline_password_touched,
            inline_private_key_passphrase_touched,
        )?;
        self.resolve_profile(profile, None)
    }

    fn apply_transient_preserved_inline_secret(
        &self,
        profile: &mut ConnectionProfile,
        connection_id: Option<&str>,
        inline_password_touched: bool,
        inline_private_key_passphrase_touched: bool,
    ) -> Result<(), AppError> {
        if profile.credential_mode != ConnectionCredentialMode::Inline {
            return Ok(());
        }
        let Some(connection_id) = connection_id else {
            return Ok(());
        };
        match profile.inline_auth_kind {
            Some(ConnectionAuthKind::Password)
                if profile.inline_password.is_none() && !inline_password_touched =>
            {
                let Some((existing, reference)) = self.stored_connection_optional(connection_id)?
                else {
                    return Ok(());
                };
                if existing.credential_mode == ConnectionCredentialMode::Inline
                    && existing.inline_auth_kind == Some(ConnectionAuthKind::Password)
                {
                    check_password_target(
                        &existing,
                        &profile.protocol,
                        &profile.host,
                        profile.port,
                    )?;
                    let reference = reference.ok_or_else(|| {
                        AppError::new(
                            "secret_missing",
                            "系统凭据不存在。",
                            format!("connection_id={}", existing.id),
                            true,
                        )
                    })?;
                    profile.inline_password = Some(self.secret_store.get_secret(&reference)?);
                }
            }
            Some(ConnectionAuthKind::PrivateKey)
                if profile.inline_private_key_passphrase.is_none()
                    && !inline_private_key_passphrase_touched =>
            {
                let Some((existing, reference)) = self.stored_connection_optional(connection_id)?
                else {
                    return Ok(());
                };
                if existing.credential_mode == ConnectionCredentialMode::Inline
                    && existing.inline_auth_kind == Some(ConnectionAuthKind::PrivateKey)
                {
                    profile.inline_private_key_passphrase = reference
                        .as_ref()
                        .map(|reference| self.secret_store.get_secret(reference))
                        .transpose()?;
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn resolve_profile(
        &self,
        profile: ConnectionProfile,
        prompt: Option<RuntimeCredentialInput>,
    ) -> Result<ResolvedSshConfig, AppError> {
        let (auth_kind, password, private_key_path, private_key_passphrase) =
            match profile.credential_mode {
                ConnectionCredentialMode::Saved => {
                    let credential_id = profile.credential_id.as_deref().ok_or_else(|| {
                        AppError::new(
                            "connection_credential_missing",
                            "连接缺少保存的凭据。",
                            format!("connection_id={}", profile.id),
                            true,
                        )
                    })?;
                    let (credential, secret_ref) = self.stored_credential(credential_id)?;
                    match credential.kind {
                        ConnectionAuthKind::Password => {
                            let secret_ref = secret_ref.ok_or_else(|| {
                                AppError::new(
                                    "secret_missing",
                                    "系统凭据不存在。",
                                    format!("credential_id={credential_id}"),
                                    true,
                                )
                            })?;
                            (
                                ConnectionAuthKind::Password,
                                Some(self.secret_store.get_secret(&secret_ref)?),
                                None,
                                None,
                            )
                        }
                        ConnectionAuthKind::PrivateKey => {
                            let passphrase = secret_ref
                                .as_ref()
                                .map(|reference| self.secret_store.get_secret(reference))
                                .transpose()?;
                            (
                                ConnectionAuthKind::PrivateKey,
                                None,
                                credential.private_key_path,
                                passphrase,
                            )
                        }
                    }
                }
                ConnectionCredentialMode::Inline => {
                    let auth_kind = profile.inline_auth_kind.clone().ok_or_else(|| {
                        AppError::new(
                            "terminal_auth_missing",
                            "连接缺少认证方式。",
                            format!("connection_id={}", profile.id),
                            true,
                        )
                    })?;
                    (
                        auth_kind,
                        profile.inline_password,
                        profile.inline_private_key_path,
                        profile.inline_private_key_passphrase,
                    )
                }
                ConnectionCredentialMode::Prompt => {
                    let prompt = prompt.ok_or_else(|| {
                        AppError::new(
                            "credential_prompt_required",
                            "请输入本次连接凭据。",
                            format!("connection_id={}", profile.id),
                            true,
                        )
                    })?;
                    let auth_kind = prompt
                        .auth_kind
                        .or(profile.prompt_auth_kind.clone())
                        .unwrap_or(ConnectionAuthKind::Password);
                    (
                        auth_kind,
                        prompt.password,
                        prompt.private_key_path,
                        prompt.private_key_passphrase,
                    )
                }
            };

        validate_auth_material(&auth_kind, password.as_ref(), private_key_path.as_ref())?;
        let (password, private_key_path, private_key_passphrase) = match auth_kind {
            ConnectionAuthKind::Password => (password, None, None),
            ConnectionAuthKind::PrivateKey => (None, private_key_path, private_key_passphrase),
        };
        Ok(ResolvedSshConfig {
            connection_id: profile.id,
            host: profile.host,
            port: profile.port,
            username: profile.username,
            auth_kind,
            password,
            private_key_path,
            private_key_passphrase,
            proxy: profile.proxy,
            jump: profile.jump,
            advanced: profile.advanced,
        })
    }

    fn stored_connection(
        &self,
        id: &str,
    ) -> Result<(ConnectionProfile, Option<SecretReference>), AppError> {
        self.stored_connection_optional(id)?.ok_or_else(|| {
            AppError::new(
                "connection_missing",
                "连接不存在。",
                format!("connection_id={id}"),
                false,
            )
        })
    }

    fn stored_connection_optional(
        &self,
        id: &str,
    ) -> Result<Option<(ConnectionProfile, Option<SecretReference>)>, AppError> {
        self.connection
            .query_row(
                "SELECT c.id, c.name, c.protocol, g.name, c.host, c.port, c.username,
                        c.credential_mode, c.credential_id, c.inline_auth_kind,
                        c.inline_private_key_path, c.prompt_auth_kind, c.proxy_json,
                        c.jump_json, c.advanced_json, c.rdp_json, c.vnc_json, c.telnet_json,
                        c.serial_json, c.notes, c.is_favorite,
                        c.last_connected_at, c.remote_os_id, c.remote_os_name,
                        c.remote_os_version, c.created_at, c.updated_at,
                        c.inline_secret_ref, c.inline_secret_slot_id, c.uulan_json
                   FROM connections c
                   LEFT JOIN connection_groups g ON g.id = c.group_id
                  WHERE c.id = ?1",
                params![id],
                |row| {
                    let profile = row_to_connection_profile(row)?;
                    let account: Option<String> = row.get(27)?;
                    let slot_id: Option<String> = row.get(28)?;
                    let reference = account.map(|account| SecretReference {
                        service: VAULT_SERVICE,
                        slot_id: slot_id.unwrap_or_else(|| account.clone()),
                        account,
                        kind: profile
                            .inline_auth_kind
                            .as_ref()
                            .map(|kind| match kind {
                                ConnectionAuthKind::Password => SecretKind::InlinePassword,
                                ConnectionAuthKind::PrivateKey => {
                                    SecretKind::InlinePrivateKeyPassphrase
                                }
                            })
                            .unwrap_or(SecretKind::InlinePassword),
                    });
                    Ok((profile, reference))
                },
            )
            .optional()
            .map_err(sqlite_repository_error)
    }

    fn stored_credential(
        &self,
        id: &str,
    ) -> Result<(CredentialProfile, Option<SecretReference>), AppError> {
        self.stored_credential_optional(id)?.ok_or_else(|| {
            AppError::new(
                "credential_missing",
                "连接引用的凭据不存在。",
                format!("credential_id={id}"),
                true,
            )
        })
    }

    fn stored_credential_optional(
        &self,
        id: &str,
    ) -> Result<Option<(CredentialProfile, Option<SecretReference>)>, AppError> {
        self.connection
            .query_row(
                "SELECT id, name, username, kind, private_key_path, notes, created_at,
                        updated_at, secret_ref, secret_slot_id
                   FROM credentials WHERE id = ?1",
                params![id],
                |row| {
                    let credential = row_to_credential_profile(row)?;
                    let account: Option<String> = row.get(8)?;
                    let slot_id: Option<String> = row.get(9)?;
                    let reference = account.map(|account| SecretReference {
                        service: VAULT_SERVICE,
                        slot_id: slot_id.unwrap_or_else(|| account.clone()),
                        account,
                        kind: match credential.kind {
                            ConnectionAuthKind::Password => SecretKind::Password,
                            ConnectionAuthKind::PrivateKey => SecretKind::PrivateKeyPassphrase,
                        },
                    });
                    Ok((credential, reference))
                },
            )
            .optional()
            .map_err(sqlite_repository_error)
    }

    fn prepare_inline_secret(
        &self,
        id: &str,
        validated: &crate::connections::ValidatedConnectionProfileInput,
        existing: Option<&(ConnectionProfile, Option<SecretReference>)>,
        duplicate_source: Option<&(ConnectionProfile, Option<SecretReference>)>,
    ) -> Result<(Option<String>, Option<String>), AppError> {
        match validated.inline_auth_kind.as_ref() {
            Some(ConnectionAuthKind::Password) => {
                let reference = SecretReference::connection(id, SecretKind::InlinePassword);
                match validated.inline_password.as_deref() {
                    Some(password) => {
                        self.secret_store.set_secret(&reference, password)?;
                        Ok((Some(reference.account), Some(reference.slot_id)))
                    }
                    None if !validated.inline_password_touched => {
                        // Never silently copy an unrelated password into or out of a cleartext LAN profile.
                        if let Some((source, _)) = duplicate_source.or(existing) {
                            check_password_target(
                                source,
                                &validated.protocol,
                                &validated.host,
                                validated.port,
                            )?;
                        }
                        if let Some(source) = duplicate_source {
                            self.copy_inline_secret(id, source, &ConnectionAuthKind::Password)
                        } else {
                            preserve_inline_secret(existing, &ConnectionAuthKind::Password)
                        }
                    }
                    None => Err(AppError::new(
                        "connection_password_missing",
                        "请填写 SSH 密码。",
                        "inline password is empty",
                        true,
                    )),
                }
            }
            Some(ConnectionAuthKind::PrivateKey) => {
                let reference =
                    SecretReference::connection(id, SecretKind::InlinePrivateKeyPassphrase);
                match validated.inline_private_key_passphrase.as_deref() {
                    Some(passphrase) => {
                        self.secret_store.set_secret(&reference, passphrase)?;
                        Ok((Some(reference.account), Some(reference.slot_id)))
                    }
                    None if !validated.inline_private_key_passphrase_touched => {
                        if let Some(source) = duplicate_source {
                            self.copy_inline_secret(id, source, &ConnectionAuthKind::PrivateKey)
                        } else {
                            preserve_inline_secret(existing, &ConnectionAuthKind::PrivateKey)
                        }
                    }
                    None => Ok((None, None)),
                }
            }
            None => Ok((None, None)),
        }
    }

    fn copy_inline_secret(
        &self,
        id: &str,
        source: &(ConnectionProfile, Option<SecretReference>),
        auth_kind: &ConnectionAuthKind,
    ) -> Result<(Option<String>, Option<String>), AppError> {
        let (source_profile, source_reference) = source;
        if source_profile.credential_mode != ConnectionCredentialMode::Inline
            || source_profile.inline_auth_kind.as_ref() != Some(auth_kind)
        {
            return missing_inline_secret_for_preserve(auth_kind);
        }
        let Some(source_reference) = source_reference else {
            return if *auth_kind == ConnectionAuthKind::PrivateKey {
                Ok((None, None))
            } else {
                Err(AppError::new(
                    "secret_missing",
                    "加密保险库中不存在该凭据。",
                    format!("connection_id={}", source_profile.id),
                    true,
                ))
            };
        };
        let target_kind = match auth_kind {
            ConnectionAuthKind::Password => SecretKind::InlinePassword,
            ConnectionAuthKind::PrivateKey => SecretKind::InlinePrivateKeyPassphrase,
        };
        let target_reference = SecretReference::connection(id, target_kind);
        let secret = self.secret_store.get_secret(source_reference)?;
        self.secret_store.set_secret(&target_reference, &secret)?;
        Ok((
            Some(target_reference.account),
            Some(target_reference.slot_id),
        ))
    }

    pub fn known_host_trust(
        &self,
        info: HostKeyInfo,
        now: &str,
    ) -> Result<KnownHostEntry, AppError> {
        let host = normalize_known_host_host(&info.host);
        let existing = self
            .connection
            .query_row(
                "SELECT first_trusted_at FROM known_hosts
                  WHERE host = ?1 AND port = ?2 AND key_algorithm = ?3",
                params![host, info.port, info.key_algorithm],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(sqlite_repository_error)?;
        let first_trusted_at = existing.unwrap_or_else(|| now.to_string());
        self.connection
            .execute(
                "INSERT INTO known_hosts(
                    host, port, key_algorithm, fingerprint_sha256, public_key,
                    first_trusted_at, last_seen_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                ON CONFLICT(host, port, key_algorithm) DO UPDATE SET
                    fingerprint_sha256 = excluded.fingerprint_sha256,
                    public_key = excluded.public_key,
                    last_seen_at = excluded.last_seen_at",
                params![
                    host,
                    info.port,
                    info.key_algorithm,
                    info.fingerprint_sha256,
                    info.public_key,
                    first_trusted_at,
                    now,
                ],
            )
            .map_err(sqlite_repository_error)?;
        Ok(KnownHostEntry {
            id: format!("{}:{}:{}", host, info.port, info.key_algorithm),
            host,
            port: info.port,
            key_algorithm: info.key_algorithm,
            fingerprint_sha256: info.fingerprint_sha256,
            public_key: info.public_key,
            trusted_at: first_trusted_at,
            updated_at: now.to_string(),
        })
    }

    pub fn known_host_check(
        &self,
        host: &str,
        port: u16,
        info: HostKeyInfo,
    ) -> Result<KnownHostCheck, AppError> {
        let host = normalize_known_host_host(host);
        let current = self
            .connection
            .query_row(
                "SELECT host, port, key_algorithm, fingerprint_sha256, public_key,
                        first_trusted_at, last_seen_at
                   FROM known_hosts
                  WHERE host = ?1 AND port = ?2 AND key_algorithm = ?3",
                params![host, port, info.key_algorithm],
                |row| {
                    Ok(KnownHostEntry {
                        id: format!(
                            "{}:{}:{}",
                            row.get::<_, String>(0)?,
                            row.get::<_, u16>(1)?,
                            row.get::<_, String>(2)?
                        ),
                        host: row.get(0)?,
                        port: row.get(1)?,
                        key_algorithm: row.get(2)?,
                        fingerprint_sha256: row.get(3)?,
                        public_key: row.get(4)?,
                        trusted_at: row.get(5)?,
                        updated_at: row.get(6)?,
                    })
                },
            )
            .optional()
            .map_err(sqlite_repository_error)?;
        Ok(match current {
            Some(entry) if entry.fingerprint_sha256 == info.fingerprint_sha256 => {
                KnownHostCheck::Trusted { entry }
            }
            Some(entry) => KnownHostCheck::Changed {
                current: entry,
                host_key: info,
            },
            None => KnownHostCheck::Unknown { host_key: info },
        })
    }

    pub fn tunnel_list(&self) -> Result<Vec<TunnelRule>, AppError> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT id, name, kind, connection_id, local_host, local_port,
                        remote_host, remote_port, auto_start, created_at, updated_at
                   FROM tunnels ORDER BY created_at ASC, name ASC",
            )
            .map_err(sqlite_repository_error)?;
        let rows = statement
            .query_map([], row_to_tunnel_rule)
            .map_err(sqlite_repository_error)?;
        collect_rows(rows)
    }

    pub fn tunnel_get(&self, id: &str) -> Result<Option<TunnelRule>, AppError> {
        self.connection
            .query_row(
                "SELECT id, name, kind, connection_id, local_host, local_port,
                        remote_host, remote_port, auto_start, created_at, updated_at
                   FROM tunnels WHERE id = ?1",
                params![id],
                row_to_tunnel_rule,
            )
            .optional()
            .map_err(sqlite_repository_error)
    }

    pub fn tunnel_upsert(&self, input: TunnelRuleInput, now: &str) -> Result<TunnelRule, AppError> {
        let validated = validate_tunnel_rule_input(input)?;
        let id = validated
            .id
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let created_at = self
            .connection
            .query_row(
                "SELECT created_at FROM tunnels WHERE id = ?1",
                params![id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(sqlite_repository_error)?
            .unwrap_or_else(|| now.to_string());
        let name = validated
            .name
            .clone()
            .unwrap_or_else(|| default_tunnel_rule_name(&validated));
        self.connection
            .execute(
                "INSERT INTO tunnels(
                    id, name, kind, connection_id, local_host, local_port,
                    remote_host, remote_port, auto_start, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    kind = excluded.kind,
                    connection_id = excluded.connection_id,
                    local_host = excluded.local_host,
                    local_port = excluded.local_port,
                    remote_host = excluded.remote_host,
                    remote_port = excluded.remote_port,
                    auto_start = excluded.auto_start,
                    updated_at = excluded.updated_at",
                params![
                    id,
                    name,
                    enum_value(&validated.kind)?,
                    validated.connection_id,
                    validated.local_host,
                    validated.local_port,
                    validated.remote_host,
                    validated.remote_port,
                    if validated.auto_start { 1 } else { 0 },
                    created_at,
                    now,
                ],
            )
            .map_err(sqlite_repository_error)?;
        self.tunnel_get(&id)?.ok_or_else(|| {
            AppError::new(
                "tunnel_rule_missing",
                "隧道规则不存在。",
                format!("rule_id={id}"),
                false,
            )
        })
    }

    pub fn tunnel_delete(&self, id: &str) -> Result<(), AppError> {
        let changed = self
            .connection
            .execute("DELETE FROM tunnels WHERE id = ?1", params![id])
            .map_err(sqlite_repository_error)?;
        if changed == 0 {
            return Err(AppError::new(
                "tunnel_rule_missing",
                "隧道规则不存在。",
                format!("rule_id={id}"),
                false,
            ));
        }
        Ok(())
    }

    pub fn command_snippet_list(&self) -> Result<Vec<CommandSnippet>, AppError> {
        let mut statement = self
            .connection
            .prepare(
                "SELECT id, title, command, description, group_name, tags_json, favorite,
                        use_count, last_used_at, created_at, updated_at
                   FROM command_snippets
                  ORDER BY group_name ASC,
                           favorite DESC,
                           COALESCE(last_used_at, updated_at) DESC,
                           updated_at DESC,
                           title ASC",
            )
            .map_err(sqlite_repository_error)?;
        let rows = statement
            .query_map([], row_to_command_snippet)
            .map_err(sqlite_repository_error)?;
        collect_rows(rows)
    }

    pub fn command_snippet_upsert(
        &self,
        input: CommandSnippetInput,
        now: &str,
    ) -> Result<CommandSnippet, AppError> {
        let validated = validate_command_snippet_input(input)?;
        let id = validated
            .id
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let existing = self
            .connection
            .query_row(
                "SELECT created_at, use_count, last_used_at
                   FROM command_snippets WHERE id = ?1",
                params![id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, Option<String>>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(sqlite_repository_error)?;
        let (created_at, use_count, last_used_at) =
            existing.unwrap_or_else(|| (now.to_string(), 0, None));
        let tags_json = serde_json::to_string(&validated.tags).map_err(sqlite_serialize_error)?;
        self.connection
            .execute(
                "INSERT INTO command_snippets(
                    id, title, command, description, group_name, tags_json, favorite,
                    use_count, last_used_at, created_at, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                ON CONFLICT(id) DO UPDATE SET
                    title = excluded.title,
                    command = excluded.command,
                    description = excluded.description,
                    group_name = excluded.group_name,
                    tags_json = excluded.tags_json,
                    favorite = excluded.favorite,
                    updated_at = excluded.updated_at",
                params![
                    id,
                    validated.title,
                    validated.command,
                    validated.description,
                    validated.group,
                    tags_json,
                    if validated.favorite { 1 } else { 0 },
                    use_count,
                    last_used_at,
                    created_at,
                    now,
                ],
            )
            .map_err(sqlite_repository_error)?;
        self.command_snippet_get(&id)?.ok_or_else(|| {
            AppError::new(
                "command_snippet_missing",
                "命令片段不存在。",
                format!("snippet_id={id}"),
                false,
            )
        })
    }

    pub fn command_snippet_delete(&self, request: CommandSnippetIdRequest) -> Result<(), AppError> {
        let changed = self
            .connection
            .execute(
                "DELETE FROM command_snippets WHERE id = ?1",
                params![request.id],
            )
            .map_err(sqlite_repository_error)?;
        if changed == 0 {
            return Err(AppError::new(
                "command_snippet_missing",
                "命令片段不存在。",
                "snippet id missing",
                false,
            ));
        }
        Ok(())
    }

    pub fn command_snippet_mark_used(
        &self,
        request: CommandSnippetIdRequest,
        now: &str,
    ) -> Result<CommandSnippet, AppError> {
        let changed = self
            .connection
            .execute(
                "UPDATE command_snippets
                    SET use_count = use_count + 1,
                        last_used_at = ?1,
                        updated_at = ?1
                  WHERE id = ?2",
                params![now, &request.id],
            )
            .map_err(sqlite_repository_error)?;
        if changed == 0 {
            return Err(AppError::new(
                "command_snippet_missing",
                "命令片段不存在。",
                "snippet id missing",
                false,
            ));
        }
        self.command_snippet_get(&request.id)?.ok_or_else(|| {
            AppError::new(
                "command_snippet_missing",
                "命令片段不存在。",
                format!("snippet_id={}", request.id),
                false,
            )
        })
    }

    pub fn command_history_list(
        &self,
        request: CommandHistoryListRequest,
    ) -> Result<Vec<CommandHistoryEntry>, AppError> {
        let limit = i64::from(normalize_command_history_limit(request.limit));
        if let Some(scope) = request.scope {
            let scope_kind = enum_value(&scope.scope_kind)?;
            let mut statement = self
                .connection
                .prepare(
                    "SELECT history.id, history.command, scope.source,
                            scope.target_count, scope.append_enter,
                            scope.use_count, scope.last_used_at, history.created_at
                       FROM command_history history
                       JOIN command_history_scopes scope ON scope.history_id = history.id
                      WHERE scope.scope_kind = ?1 AND scope.scope_id = ?2
                      ORDER BY scope.last_used_at DESC, history.created_at DESC
                      LIMIT ?3",
                )
                .map_err(sqlite_repository_error)?;
            let rows = statement
                .query_map(
                    params![scope_kind, scope.scope_id.trim(), limit],
                    row_to_command_history_entry,
                )
                .map_err(sqlite_repository_error)?;
            return collect_rows(rows);
        }

        let mut statement = self
            .connection
            .prepare(
                "SELECT id, command, source, target_count, append_enter,
                        use_count, last_used_at, created_at
                   FROM command_history
                  ORDER BY last_used_at DESC, created_at DESC
                  LIMIT ?1",
            )
            .map_err(sqlite_repository_error)?;
        let rows = statement
            .query_map(params![limit], row_to_command_history_entry)
            .map_err(sqlite_repository_error)?;
        collect_rows(rows)
    }

    pub fn command_history_record(
        &self,
        request: CommandHistoryRecordRequest,
        now: &str,
    ) -> Result<CommandHistoryEntry, AppError> {
        let validated = validate_command_history_record(request)?;
        let id = uuid::Uuid::new_v4().to_string();
        self.connection
            .execute(
                "INSERT INTO command_history(
                    id, command, source, target_count, append_enter,
                    use_count, last_used_at, created_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?6)
                ON CONFLICT(command) DO UPDATE SET
                    source = excluded.source,
                    target_count = excluded.target_count,
                    append_enter = excluded.append_enter,
                    use_count = command_history.use_count + 1,
                    last_used_at = excluded.last_used_at",
                params![
                    id,
                    validated.command,
                    enum_value(&validated.source)?,
                    validated.target_count,
                    if validated.append_enter { 1 } else { 0 },
                    now,
                ],
            )
            .map_err(sqlite_repository_error)?;
        let entry = self
            .command_history_get_by_command(&validated.command)?
            .ok_or_else(|| {
                AppError::new(
                    "command_history_missing",
                    "历史命令不存在。",
                    "history command missing after record",
                    false,
                )
            })?;
        self.command_history_record_scopes(
            &entry.id,
            &validated.scopes,
            &validated.source,
            validated.target_count,
            validated.append_enter,
            now,
        )?;
        Ok(entry)
    }

    pub fn command_history_delete(&self, request: CommandHistoryIdRequest) -> Result<(), AppError> {
        let changed = self
            .connection
            .execute(
                "DELETE FROM command_history WHERE id = ?1",
                params![request.id],
            )
            .map_err(sqlite_repository_error)?;
        if changed == 0 {
            return Err(AppError::new(
                "command_history_missing",
                "历史命令不存在。",
                "history id missing",
                false,
            ));
        }
        Ok(())
    }

    pub fn command_history_clear(&self) -> Result<(), AppError> {
        self.connection
            .execute("DELETE FROM command_history", [])
            .map_err(sqlite_repository_error)?;
        Ok(())
    }

    fn command_snippet_get(&self, id: &str) -> Result<Option<CommandSnippet>, AppError> {
        self.connection
            .query_row(
                "SELECT id, title, command, description, group_name, tags_json, favorite,
                        use_count, last_used_at, created_at, updated_at
                   FROM command_snippets WHERE id = ?1",
                params![id],
                row_to_command_snippet,
            )
            .optional()
            .map_err(sqlite_repository_error)
    }

    fn command_history_get_by_command(
        &self,
        command: &str,
    ) -> Result<Option<CommandHistoryEntry>, AppError> {
        self.connection
            .query_row(
                "SELECT id, command, source, target_count, append_enter,
                        use_count, last_used_at, created_at
                   FROM command_history WHERE command = ?1",
                params![command],
                row_to_command_history_entry,
            )
            .optional()
            .map_err(sqlite_repository_error)
    }

    fn command_history_record_scopes(
        &self,
        history_id: &str,
        scopes: &[CommandHistoryScope],
        source: &crate::command_library::CommandHistorySource,
        target_count: u32,
        append_enter: bool,
        now: &str,
    ) -> Result<(), AppError> {
        let source = enum_value(source)?;
        for scope in scopes {
            self.connection
                .execute(
                    "INSERT INTO command_history_scopes(
                        history_id, scope_kind, scope_id, source, target_count, append_enter,
                        use_count, last_used_at, created_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7)
                    ON CONFLICT(history_id, scope_kind, scope_id) DO UPDATE SET
                        source = excluded.source,
                        target_count = excluded.target_count,
                        append_enter = excluded.append_enter,
                        use_count = command_history_scopes.use_count + 1,
                        last_used_at = excluded.last_used_at",
                    params![
                        history_id,
                        enum_value(&scope.scope_kind)?,
                        scope.scope_id.as_str(),
                        source.as_str(),
                        target_count,
                        if append_enter { 1 } else { 0 },
                        now,
                    ],
                )
                .map_err(sqlite_repository_error)?;
        }
        Ok(())
    }

    fn existing_connection_meta(
        &self,
        id: &str,
    ) -> Result<Option<ExistingConnectionMeta>, AppError> {
        self.connection
            .query_row(
                "SELECT created_at, protocol, is_favorite, host, port, username,
                        last_connected_at, remote_os_id, remote_os_name, remote_os_version
                   FROM connections WHERE id = ?1",
                params![id],
                |row| {
                    Ok(ExistingConnectionMeta {
                        created_at: row.get(0)?,
                        protocol: serde_json::from_value(serde_json::Value::String(row.get(1)?))
                            .map_err(from_serde_row_error)?,
                        is_favorite: row.get::<_, i64>(2)? != 0,
                        host: row.get(3)?,
                        port: row.get(4)?,
                        username: row.get(5)?,
                        last_connected_at: row.get(6)?,
                        remote_os_id: row.get(7)?,
                        remote_os_name: row.get(8)?,
                        remote_os_version: row.get(9)?,
                    })
                },
            )
            .optional()
            .map_err(sqlite_repository_error)
    }

    fn ensure_group(&self, name: &str, now: &str) -> Result<String, AppError> {
        if let Some(id) = self
            .connection
            .query_row(
                "SELECT id FROM connection_groups WHERE name = ?1",
                params![name],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(sqlite_repository_error)?
        {
            return Ok(id);
        }

        let id = uuid::Uuid::new_v4().to_string();
        self.connection
            .execute(
                "INSERT INTO connection_groups(id, name, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, 0, ?3, ?3)",
                params![id, name, now],
            )
            .map_err(sqlite_repository_error)?;
        Ok(id)
    }
}

fn row_to_connection_profile(row: &rusqlite::Row<'_>) -> rusqlite::Result<ConnectionProfile> {
    let protocol: String = row.get(2)?;
    let credential_mode: String = row.get(7)?;
    let inline_auth_kind: Option<String> = row.get(9)?;
    let prompt_auth_kind: Option<String> = row.get(11)?;
    let proxy_json: String = row.get(12)?;
    let jump_json: String = row.get(13)?;
    let advanced_json: String = row.get(14)?;
    let rdp_json: Option<String> = row.get(15)?;
    let vnc_json: Option<String> = row.get(16)?;
    let telnet_json: Option<String> = row.get(17)?;
    let serial_json: Option<String> = row.get(18)?;
    Ok(ConnectionProfile {
        id: row.get(0)?,
        name: row.get(1)?,
        protocol: serde_json::from_value(serde_json::Value::String(protocol))
            .map_err(from_serde_row_error)?,
        group: row.get(3)?,
        host: row.get(4)?,
        port: row.get(5)?,
        username: row.get(6)?,
        credential_mode: serde_json::from_value(serde_json::Value::String(credential_mode))
            .map_err(from_serde_row_error)?,
        credential_id: row.get(8)?,
        inline_auth_kind: optional_enum_from_string(inline_auth_kind)?,
        inline_password: None,
        inline_private_key_path: row.get(10)?,
        inline_private_key_passphrase: None,
        prompt_auth_kind: optional_enum_from_string(prompt_auth_kind)?,
        proxy: serde_json::from_str(&proxy_json).map_err(from_serde_row_error)?,
        jump: serde_json::from_str(&jump_json).map_err(from_serde_row_error)?,
        advanced: serde_json::from_str(&advanced_json).map_err(from_serde_row_error)?,
        rdp: parse_optional_json(rdp_json)?,
        vnc: parse_optional_json(vnc_json)?,
        uulan: parse_optional_json(row.get("uulan_json")?)?,
        telnet: parse_optional_json(telnet_json)?,
        serial: parse_optional_json(serial_json)?,
        notes: row.get(19)?,
        is_favorite: row.get::<_, i64>(20)? != 0,
        last_connected_at: row.get(21)?,
        remote_os_id: row.get(22)?,
        remote_os_name: row.get(23)?,
        remote_os_version: row.get(24)?,
        created_at: row.get(25)?,
        updated_at: row.get(26)?,
        auth_kind: None,
        password: None,
        private_key_path: None,
        private_key_passphrase: None,
    })
}

fn row_to_tunnel_rule(row: &rusqlite::Row<'_>) -> rusqlite::Result<TunnelRule> {
    let kind: String = row.get(2)?;
    Ok(TunnelRule {
        id: row.get(0)?,
        name: row.get(1)?,
        kind: serde_json::from_value(serde_json::Value::String(kind))
            .map_err(from_serde_row_error)?,
        connection_id: row.get(3)?,
        local_host: row.get(4)?,
        local_port: row.get(5)?,
        remote_host: row.get(6)?,
        remote_port: row.get(7)?,
        auto_start: row.get::<_, i64>(8)? != 0,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

fn row_to_command_snippet(row: &rusqlite::Row<'_>) -> rusqlite::Result<CommandSnippet> {
    let tags_json: String = row.get(5)?;
    let tags = serde_json::from_str(&tags_json).map_err(from_serde_row_error)?;
    Ok(CommandSnippet {
        id: row.get(0)?,
        title: row.get(1)?,
        command: row.get(2)?,
        description: row.get(3)?,
        group: normalize_command_snippet_group(Some(row.get::<_, String>(4)?.as_str())),
        tags,
        favorite: row.get::<_, i64>(6)? != 0,
        use_count: row_i64_to_u32(row.get(7)?)?,
        last_used_at: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    })
}

fn row_to_command_history_entry(row: &rusqlite::Row<'_>) -> rusqlite::Result<CommandHistoryEntry> {
    let source: String = row.get(2)?;
    Ok(CommandHistoryEntry {
        id: row.get(0)?,
        command: row.get(1)?,
        source: serde_json::from_value(serde_json::Value::String(source))
            .map_err(from_serde_row_error)?,
        target_count: row_i64_to_u32(row.get(3)?)?,
        append_enter: row.get::<_, i64>(4)? != 0,
        use_count: row_i64_to_u32(row.get(5)?)?,
        last_used_at: row.get(6)?,
        created_at: row.get(7)?,
    })
}

fn row_i64_to_u32(value: i64) -> rusqlite::Result<u32> {
    u32::try_from(value).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            0,
            rusqlite::types::Type::Integer,
            Box::new(error),
        )
    })
}

fn collect_rows<I, T>(rows: I) -> Result<Vec<T>, AppError>
where
    I: IntoIterator<Item = rusqlite::Result<T>>,
{
    let mut items = Vec::new();
    for row in rows {
        items.push(row.map_err(sqlite_repository_error)?);
    }
    Ok(items)
}
fn row_to_credential_profile(row: &rusqlite::Row<'_>) -> rusqlite::Result<CredentialProfile> {
    let kind: String = row.get(3)?;
    Ok(CredentialProfile {
        id: row.get(0)?,
        name: row.get(1)?,
        username: Some(row.get(2)?),
        kind: serde_json::from_value(serde_json::Value::String(kind))
            .map_err(from_serde_row_error)?,
        password: None,
        private_key_path: row.get(4)?,
        private_key_passphrase: None,
        notes: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn enum_value<T: serde::Serialize>(value: &T) -> Result<String, AppError> {
    let value = serde_json::to_value(value).map_err(sqlite_serialize_error)?;
    value.as_str().map(ToOwned::to_owned).ok_or_else(|| {
        AppError::new(
            "sqlite_store_serialize_failed",
            "SQLite 存储序列化失败。",
            "enum did not serialize to string",
            true,
        )
    })
}

fn validate_auth_material(
    auth_kind: &ConnectionAuthKind,
    password: Option<&String>,
    private_key_path: Option<&String>,
) -> Result<(), AppError> {
    match auth_kind {
        ConnectionAuthKind::Password if password.is_none_or(|value| value.trim().is_empty()) => {
            Err(AppError::new(
                "terminal_auth_missing",
                "请填写密码或选择私钥。",
                "password is empty",
                true,
            ))
        }
        ConnectionAuthKind::PrivateKey
            if private_key_path.is_none_or(|value| value.trim().is_empty()) =>
        {
            Err(AppError::new(
                "terminal_auth_missing",
                "请填写密码或选择私钥。",
                "private_key_path is empty",
                true,
            ))
        }
        _ => Ok(()),
    }
}

fn ensure_ssh_profile(profile: &ConnectionProfile) -> Result<(), AppError> {
    if profile.protocol == ConnectionProtocol::Ssh {
        return Ok(());
    }
    Err(connection_protocol_unsupported(
        &profile.id,
        &profile.protocol,
    ))
}

fn connection_protocol_unsupported(connection_id: &str, protocol: &ConnectionProtocol) -> AppError {
    AppError::new(
        "connection_protocol_unsupported",
        "该操作仅支持 SSH 连接。",
        format!("connection_id={connection_id}, protocol={protocol:?}"),
        true,
    )
}

fn optional_enum_value<T: serde::Serialize>(value: &Option<T>) -> Result<Option<String>, AppError> {
    value
        .as_ref()
        .map(|item| {
            serde_json::to_value(item)
                .map_err(sqlite_serialize_error)
                .and_then(|value| {
                    value.as_str().map(ToOwned::to_owned).ok_or_else(|| {
                        AppError::new(
                            "sqlite_store_serialize_failed",
                            "SQLite 存储序列化失败。",
                            "enum did not serialize to string",
                            true,
                        )
                    })
                })
        })
        .transpose()
}

fn optional_enum_from_string<T>(value: Option<String>) -> rusqlite::Result<Option<T>>
where
    T: serde::de::DeserializeOwned,
{
    value
        .map(|item| {
            serde_json::from_value(serde_json::Value::String(item)).map_err(from_serde_row_error)
        })
        .transpose()
}

fn parse_optional_json<T>(value: Option<String>) -> rusqlite::Result<Option<T>>
where
    T: DeserializeOwned,
{
    value
        .and_then(|item| {
            let trimmed = item.trim().to_string();
            (!trimmed.is_empty()).then_some(trimmed)
        })
        .map(|item| serde_json::from_str(&item).map_err(from_serde_row_error))
        .transpose()
}

fn from_serde_row_error(error: serde_json::Error) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(error))
}

fn sqlite_repository_error(error: rusqlite::Error) -> AppError {
    AppError::new(
        "sqlite_store_query_failed",
        "SQLite 存储查询失败。",
        error,
        true,
    )
}

fn sqlite_serialize_error(error: serde_json::Error) -> AppError {
    AppError::new(
        "sqlite_store_serialize_failed",
        "SQLite 存储序列化失败。",
        error,
        true,
    )
}

fn trim_optional(value: Option<&String>) -> Option<String> {
    value
        .map(|item| item.trim())
        .filter(|item| !item.is_empty())
        .map(ToOwned::to_owned)
}

fn check_password_target(
    source: &ConnectionProfile,
    protocol: &ConnectionProtocol,
    host: &str,
    port: u16,
) -> Result<(), AppError> {
    if (source.protocol == ConnectionProtocol::Uulan || *protocol == ConnectionProtocol::Uulan)
        && (source.protocol != *protocol || source.host != host || source.port != port)
    {
        return Err(AppError::new(
            "connection_password_missing",
            "切换 UULAN 协议或目标后请重新填写密码。",
            "UULAN protocol or target changed",
            true,
        ));
    }
    Ok(())
}

fn preserve_inline_secret(
    existing: Option<&(ConnectionProfile, Option<SecretReference>)>,
    auth_kind: &ConnectionAuthKind,
) -> Result<(Option<String>, Option<String>), AppError> {
    let Some((profile, reference)) = existing else {
        return missing_inline_secret_for_preserve(auth_kind);
    };
    if profile.credential_mode != ConnectionCredentialMode::Inline
        || profile.inline_auth_kind.as_ref() != Some(auth_kind)
    {
        return missing_inline_secret_for_preserve(auth_kind);
    }
    match reference {
        Some(reference) => Ok((
            Some(reference.account.clone()),
            Some(reference.slot_id.clone()),
        )),
        None if *auth_kind == ConnectionAuthKind::PrivateKey => Ok((None, None)),
        None => Err(AppError::new(
            "secret_missing",
            "加密保险库中不存在该凭据。",
            format!("connection_id={}", profile.id),
            true,
        )),
    }
}

fn missing_inline_secret_for_preserve(
    auth_kind: &ConnectionAuthKind,
) -> Result<(Option<String>, Option<String>), AppError> {
    match auth_kind {
        ConnectionAuthKind::Password => Err(AppError::new(
            "connection_password_missing",
            "请填写 SSH 密码。",
            "inline password is empty",
            true,
        )),
        ConnectionAuthKind::PrivateKey => Ok((None, None)),
    }
}

fn preserve_credential_secret(
    existing: Option<&(CredentialProfile, Option<SecretReference>)>,
    kind: &ConnectionAuthKind,
) -> Result<(Option<String>, Option<String>), AppError> {
    let Some((credential, reference)) = existing else {
        return missing_credential_secret_for_preserve(kind);
    };
    if &credential.kind != kind {
        return missing_credential_secret_for_preserve(kind);
    }
    match reference {
        Some(reference) => Ok((
            Some(reference.account.clone()),
            Some(reference.slot_id.clone()),
        )),
        None if *kind == ConnectionAuthKind::PrivateKey => Ok((None, None)),
        None => Err(AppError::new(
            "secret_missing",
            "加密保险库中不存在该凭据。",
            format!("credential_id={}", credential.id),
            true,
        )),
    }
}

fn missing_credential_secret_for_preserve(
    kind: &ConnectionAuthKind,
) -> Result<(Option<String>, Option<String>), AppError> {
    match kind {
        ConnectionAuthKind::Password => Err(AppError::new(
            "credential_password_missing",
            "请填写账号密码。",
            "credential password is empty",
            true,
        )),
        ConnectionAuthKind::PrivateKey => Ok((None, None)),
    }
}

fn sync_secret_kind_from_db(kind: Option<&str>, inline: bool) -> Result<SecretKind, AppError> {
    match (inline, kind) {
        (true, Some("password")) => Ok(SecretKind::InlinePassword),
        (true, Some("private_key")) => Ok(SecretKind::InlinePrivateKeyPassphrase),
        (false, Some("password")) => Ok(SecretKind::Password),
        (false, Some("private_key")) => Ok(SecretKind::PrivateKeyPassphrase),
        _ => Err(AppError::new(
            "sync_snapshot_incompatible",
            "同步快照凭据类型不兼容。",
            format!("kind={:?}, inline={inline}", kind),
            true,
        )),
    }
}

fn sync_secret_kind_from_label(kind: &str) -> Result<SecretKind, AppError> {
    match kind {
        "password" => Ok(SecretKind::Password),
        "private_key_passphrase" => Ok(SecretKind::PrivateKeyPassphrase),
        "inline_password" => Ok(SecretKind::InlinePassword),
        "inline_private_key_passphrase" => Ok(SecretKind::InlinePrivateKeyPassphrase),
        _ => Err(AppError::new(
            "sync_snapshot_incompatible",
            "同步快照凭据类型不兼容。",
            format!("kind={kind}"),
            true,
        )),
    }
}

fn sync_secret_kind_label(kind: SecretKind) -> &'static str {
    match kind {
        SecretKind::Password => "password",
        SecretKind::PrivateKeyPassphrase => "private_key_passphrase",
        SecretKind::InlinePassword => "inline_password",
        SecretKind::InlinePrivateKeyPassphrase => "inline_private_key_passphrase",
    }
}

fn sync_snapshot_backup_failed(error: impl ToString) -> AppError {
    AppError::new(
        "sync_snapshot_backup_failed",
        "同步导入备份创建失败。",
        error,
        true,
    )
}

fn current_timestamp() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};

    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs().to_string())
        .unwrap_or_else(|_| "0".to_string())
}
#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use rusqlite::Connection;

    use super::StorageRepository;
    use crate::connections::{
        ConnectionAdvancedConfig, ConnectionAuthKind, ConnectionCredentialMode,
        ConnectionJumpConfig, ConnectionProfileInput, ConnectionProtocol, ConnectionProxyConfig,
        RdpConnectionConfig, SerialConnectionConfig, TelnetConnectionConfig, VncConnectionConfig,
        VncPerformanceConfig, VncPerformancePreset,
    };
    use crate::storage_vault::{InMemorySecretStore, SecretStore};
    use crate::terminal::serial::{SerialFlowControl, SerialParity};
    use crate::terminal::telnet::{TelnetBackspaceMode, TelnetEnterMode};

    #[test]
    fn connection_upsert_stores_inline_password_in_secret_store_only() {
        let (repo, db_path, secrets) = temp_repository("inline-password");

        let saved = repo
            .connection_upsert(password_connection_input(), "2026-06-20T00:00:00+08:00")
            .unwrap();

        assert_eq!(saved.inline_password, None);
        let conn = Connection::open(db_path).unwrap();
        let (secret_ref, secret_slot_id): (String, String) = conn
            .query_row(
                "SELECT inline_secret_ref, inline_secret_slot_id FROM connections WHERE id = ?1",
                [&saved.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            secret_ref,
            format!("connection:{}:inline_password", saved.id)
        );
        assert_eq!(secret_slot_id, secret_ref);
        let reference = crate::storage_vault::SecretReference::connection(
            &saved.id,
            crate::storage_vault::SecretKind::InlinePassword,
        );
        assert_eq!(secrets.get_secret(&reference).unwrap(), "secret");
    }

    #[test]
    fn connection_upsert_preserves_username_case() {
        let (repo, _db_path, _secrets) = temp_repository("username-case");

        let saved = repo
            .connection_upsert(password_connection_input(), "2026-06-20T00:00:00+08:00")
            .unwrap();

        assert_eq!(saved.username, "root");
    }

    #[test]
    fn x11_settings_survive_repository_and_runtime_resolution() {
        let (repo, _db_path, _secrets) = temp_repository("x11-round-trip");
        let mut input = password_connection_input();
        input.advanced.x11_forwarding = crate::connections::X11ForwardingConfig {
            enabled: true,
            trusted: true,
            display: Some("127.0.0.1:1.2".into()),
            xauth_path: Some("C:/Program Files/VcXsrv/xauth.exe".into()),
        };
        let expected = input.advanced.x11_forwarding.clone();
        let saved = repo
            .connection_upsert(input, "2026-09-14T00:00:00+08:00")
            .unwrap();
        assert_eq!(
            repo.connection_get(&saved.id)
                .unwrap()
                .unwrap()
                .advanced
                .x11_forwarding,
            expected
        );
        assert_eq!(
            repo.resolve_saved_connection(&saved.id, None)
                .unwrap()
                .advanced
                .x11_forwarding,
            expected
        );
    }

    #[test]
    fn resolve_saved_connection_reads_saved_credential_secret_from_store() {
        let (repo, _db_path, _secrets) = temp_repository("saved-credential");
        let credential = repo
            .credential_upsert(password_credential_input(), "2026-06-20T00:00:00+08:00")
            .unwrap();
        let connection = repo
            .connection_upsert(
                ConnectionProfileInput {
                    credential_mode: ConnectionCredentialMode::Saved,
                    credential_id: Some(credential.id.clone()),
                    inline_password: None,
                    ..password_connection_input()
                },
                "2026-06-20T00:01:00+08:00",
            )
            .unwrap();

        let resolved = repo.resolve_saved_connection(&connection.id, None).unwrap();

        assert_eq!(resolved.password, Some("secret".to_string()));
        assert_eq!(resolved.private_key_path, None);
    }

    #[test]
    fn connection_upsert_preserves_inline_password_when_secret_not_touched() {
        let (repo, _db_path, _secrets) = temp_repository("inline-password-preserve");
        let saved = repo
            .connection_upsert(password_connection_input(), "2026-06-20T00:00:00+08:00")
            .unwrap();

        let updated = repo
            .connection_upsert(
                ConnectionProfileInput {
                    id: Some(saved.id.clone()),
                    name: Some("生产改名".to_string()),
                    inline_password: None,
                    inline_password_touched: false,
                    ..password_connection_input()
                },
                "2026-06-20T00:01:00+08:00",
            )
            .unwrap();
        let resolved = repo.resolve_saved_connection(&updated.id, None).unwrap();

        assert_eq!(updated.inline_password, None);
        assert_eq!(resolved.password, Some("secret".to_string()));
    }

    #[test]
    fn connection_upsert_duplicates_inline_password_into_an_independent_secret() {
        let (repo, _db_path, _secrets) = temp_repository("inline-password-duplicate");
        let source = repo
            .connection_upsert(password_connection_input(), "2026-06-20T00:00:00+08:00")
            .unwrap();

        let duplicate = repo
            .connection_upsert(
                ConnectionProfileInput {
                    id: None,
                    source_connection_id: Some(source.id.clone()),
                    name: Some("生产 - 副本".to_string()),
                    inline_password: None,
                    inline_password_touched: false,
                    is_favorite: Some(false),
                    last_connected_at: None,
                    remote_os_id: None,
                    remote_os_name: None,
                    remote_os_version: None,
                    ..password_connection_input()
                },
                "2026-06-20T00:01:00+08:00",
            )
            .unwrap();

        repo.connection_upsert(
            ConnectionProfileInput {
                id: Some(duplicate.id.clone()),
                source_connection_id: None,
                inline_password: Some("changed".to_string()),
                inline_password_touched: true,
                ..password_connection_input()
            },
            "2026-06-20T00:02:00+08:00",
        )
        .unwrap();

        assert_ne!(duplicate.id, source.id);
        assert_eq!(
            repo.resolve_saved_connection(&source.id, None)
                .unwrap()
                .password,
            Some("secret".to_string())
        );
        assert_eq!(
            repo.resolve_saved_connection(&duplicate.id, None)
                .unwrap()
                .password,
            Some("changed".to_string())
        );
    }

    #[test]
    fn connection_upsert_duplicates_inline_private_key_passphrase() {
        let (repo, _db_path, _secrets) = temp_repository("inline-private-key-duplicate");
        let source = repo
            .connection_upsert(
                ConnectionProfileInput {
                    inline_auth_kind: Some(ConnectionAuthKind::PrivateKey),
                    inline_password: None,
                    inline_password_touched: false,
                    inline_private_key_path: Some("~/.ssh/id_ed25519".to_string()),
                    inline_private_key_passphrase: Some("key-secret".to_string()),
                    inline_private_key_passphrase_touched: true,
                    ..password_connection_input()
                },
                "2026-06-20T00:00:00+08:00",
            )
            .unwrap();

        let duplicate = repo
            .connection_upsert(
                ConnectionProfileInput {
                    id: None,
                    source_connection_id: Some(source.id),
                    inline_auth_kind: Some(ConnectionAuthKind::PrivateKey),
                    inline_password: None,
                    inline_password_touched: false,
                    inline_private_key_path: Some("~/.ssh/id_ed25519".to_string()),
                    inline_private_key_passphrase: None,
                    inline_private_key_passphrase_touched: false,
                    ..password_connection_input()
                },
                "2026-06-20T00:01:00+08:00",
            )
            .unwrap();
        let resolved = repo.resolve_saved_connection(&duplicate.id, None).unwrap();

        assert_eq!(
            resolved.private_key_passphrase,
            Some("key-secret".to_string())
        );
    }

    #[test]
    fn connection_upsert_rejects_missing_duplicate_source() {
        let (repo, _db_path, _secrets) = temp_repository("duplicate-source-missing");

        let error = repo
            .connection_upsert(
                ConnectionProfileInput {
                    id: None,
                    source_connection_id: Some("missing".to_string()),
                    inline_password: None,
                    inline_password_touched: false,
                    ..password_connection_input()
                },
                "2026-06-20T00:00:00+08:00",
            )
            .unwrap_err();

        assert_eq!(error.code, "connection_missing");
    }

    #[test]
    fn connection_upsert_rejects_duplicate_source_while_editing() {
        let (repo, _db_path, _secrets) = temp_repository("duplicate-source-edit");

        let error = repo
            .connection_upsert(
                ConnectionProfileInput {
                    source_connection_id: Some("conn-source".to_string()),
                    ..password_connection_input()
                },
                "2026-06-20T00:00:00+08:00",
            )
            .unwrap_err();

        assert_eq!(error.code, "connection_duplicate_source_invalid");
    }

    #[test]
    fn transient_connection_test_reuses_untouched_inline_password() {
        let (repo, _db_path, _secrets) = temp_repository("inline-password-transient-preserve");
        let saved = repo
            .connection_upsert(password_connection_input(), "2026-06-20T00:00:00+08:00")
            .unwrap();

        let resolved = repo
            .resolve_transient_connection(ConnectionProfileInput {
                id: Some(saved.id),
                name: Some("生产改名".to_string()),
                inline_password: None,
                inline_password_touched: false,
                ..password_connection_input()
            })
            .unwrap();

        assert_eq!(resolved.connection_id, "__transient_connection_test__");
        assert_eq!(resolved.password, Some("secret".to_string()));
    }

    #[test]
    fn transient_duplicate_test_reuses_source_inline_password() {
        let (repo, _db_path, _secrets) = temp_repository("inline-password-duplicate-test");
        let source = repo
            .connection_upsert(password_connection_input(), "2026-06-20T00:00:00+08:00")
            .unwrap();

        let resolved = repo
            .resolve_transient_connection(ConnectionProfileInput {
                id: None,
                source_connection_id: Some(source.id),
                inline_password: None,
                inline_password_touched: false,
                ..password_connection_input()
            })
            .unwrap();

        assert_eq!(resolved.password, Some("secret".to_string()));
    }

    #[test]
    fn connection_reveal_inline_secret_returns_only_inline_secret() {
        let (repo, _db_path, _secrets) = temp_repository("inline-password-reveal");
        let saved = repo
            .connection_upsert(password_connection_input(), "2026-06-20T00:00:00+08:00")
            .unwrap();
        let credential = repo
            .credential_upsert(password_credential_input(), "2026-06-20T00:01:00+08:00")
            .unwrap();
        let saved_mode = repo
            .connection_upsert(
                ConnectionProfileInput {
                    id: Some("conn-saved".to_string()),
                    credential_mode: ConnectionCredentialMode::Saved,
                    credential_id: Some(credential.id),
                    inline_password: None,
                    ..password_connection_input()
                },
                "2026-06-20T00:02:00+08:00",
            )
            .unwrap();

        let revealed = repo.connection_reveal_inline_secret(&saved.id).unwrap();
        let error = repo
            .connection_reveal_inline_secret(&saved_mode.id)
            .unwrap_err();

        assert_eq!(revealed.auth_kind, ConnectionAuthKind::Password);
        assert_eq!(revealed.password, Some("secret".to_string()));
        assert_eq!(revealed.private_key_passphrase, None);
        assert_eq!(error.code, "connection_inline_secret_unavailable");
    }

    #[test]
    fn rdp_connection_roundtrips_with_inline_password_secret() {
        let (repo, _db_path, _secrets) = temp_repository("rdp-roundtrip");

        let saved = repo
            .connection_upsert(
                ConnectionProfileInput {
                    id: Some("rdp-001".to_string()),
                    protocol: ConnectionProtocol::Rdp,
                    port: 3389,
                    username: "administrator".to_string(),
                    rdp: Some(RdpConnectionConfig {
                        domain: Some("CORP".to_string()),
                        ..RdpConnectionConfig::default()
                    }),
                    ..password_connection_input()
                },
                "2026-06-24T00:00:00+08:00",
            )
            .unwrap();

        assert_eq!(saved.protocol, ConnectionProtocol::Rdp);
        assert_eq!(saved.credential_mode, ConnectionCredentialMode::Inline);
        assert_eq!(saved.inline_auth_kind, Some(ConnectionAuthKind::Password));
        assert_eq!(
            saved.rdp.as_ref().and_then(|rdp| rdp.domain.as_deref()),
            Some("CORP")
        );

        let loaded = repo.connection_get("rdp-001").unwrap().unwrap();
        assert_eq!(loaded.protocol, ConnectionProtocol::Rdp);
        assert_eq!(
            loaded.rdp.as_ref().and_then(|rdp| rdp.domain.as_deref()),
            Some("CORP")
        );
        assert_eq!(
            repo.resolve_rdp_connection_secret("rdp-001").unwrap(),
            Some("secret".to_string())
        );
    }

    #[test]
    fn rdp_saved_password_credential_resolves_secret() {
        let (repo, _db_path, _secrets) = temp_repository("rdp-saved-password");
        let credential = repo
            .credential_upsert(password_credential_input(), "2026-06-24T00:00:00+08:00")
            .unwrap();
        let saved = repo
            .connection_upsert(
                ConnectionProfileInput {
                    id: Some("rdp-saved".to_string()),
                    protocol: ConnectionProtocol::Rdp,
                    port: 3389,
                    username: "administrator".to_string(),
                    credential_mode: ConnectionCredentialMode::Saved,
                    credential_id: Some(credential.id),
                    inline_password: None,
                    inline_password_touched: false,
                    rdp: Some(RdpConnectionConfig::default()),
                    ..password_connection_input()
                },
                "2026-06-24T00:01:00+08:00",
            )
            .unwrap();

        assert_eq!(saved.credential_mode, ConnectionCredentialMode::Saved);
        assert_eq!(
            repo.resolve_rdp_connection_secret(&saved.id).unwrap(),
            Some("secret".to_string())
        );
    }

    #[test]
    #[cfg(windows)]
    fn uulan_endpoints_only_include_distinct_saved_uulan_addresses() {
        let (repo, _db, _secrets) = temp_repository("uulan-discovery");
        let mut input = password_connection_input();
        repo.connection_upsert(input.clone(), "2026-01-01").unwrap();
        assert!(repo.uulan_endpoints().unwrap().is_empty());
        input.protocol = ConnectionProtocol::Uulan;
        input.username.clear();
        input.id = None;
        for port in [47800, 47800, 49000] {
            input.port = port;
            repo.connection_upsert(input.clone(), "2026-01-01").unwrap();
        }
        let mut endpoints = repo.uulan_endpoints().unwrap();
        endpoints.sort();
        assert_eq!(
            endpoints,
            [("example.com".into(), 47800), ("example.com".into(), 49000)]
        );
    }

    #[test]
    fn uulan_vault_and_profile_roundtrip() {
        let (repo, _db, _secrets) = temp_repository("uulan");
        let mut input = ConnectionProfileInput {
            protocol: ConnectionProtocol::Uulan,
            name: None,
            username: String::new(),
            port: 47800,
            uulan: Some(crate::connections::UulanConfig {
                display_id: 17,
                resolution: crate::connections::UulanResolution::R2160,
                quality: crate::connections::UulanQuality::Custom,
                custom_mbps: 55,
                hevc: true,
                fps: 120,
                chroma_444: Some(true),
                clipboard: Some(false),
                fullscreen: Some(true),
                ..Default::default()
            }),
            ..password_connection_input()
        };
        let saved = repo.connection_upsert(input.clone(), "2026-01-01").unwrap();
        assert_eq!(saved.name, "example.com");
        assert!(saved.username.is_empty() && saved.rdp.is_none() && saved.vnc.is_none());
        assert!(saved.inline_password.is_none());
        assert_eq!(repo.connection_list().unwrap()[0].uulan, input.uulan);
        assert_eq!(
            repo.resolve_viewer_password(&saved).unwrap().as_deref(),
            Some(" secret ")
        );
        input.inline_password = None;
        input.inline_password_touched = false;
        let mut changed = saved.clone();
        changed.port += 1;
        assert!(repo.resolve_viewer_password(&changed).is_err());
        let mut other = input.clone();
        other.protocol = ConnectionProtocol::Ssh;
        other.username = "user".into();
        assert!(
            matches!(repo.resolve_transient_connection(other.clone()), Err(e) if e.code == "connection_password_missing")
        );
        assert!(repo.connection_upsert(other, "2026-01-02").is_err());
        for duplicate in [false, true] {
            let mut moved = input.clone();
            if duplicate {
                moved.id = None;
                moved.source_connection_id = Some(saved.id.clone());
            }
            moved.port += 1;
            assert!(repo.connection_upsert(moved.clone(), "2026-01-02").is_err());
            moved.port = input.port;
            moved.host = "other.example".into();
            assert!(repo.connection_upsert(moved, "2026-01-02").is_err());
        }
        input.uulan.as_mut().unwrap().audio = Some(false);
        let updated = repo.connection_upsert(input.clone(), "2026-01-02").unwrap();
        assert_eq!(updated.uulan, input.uulan);
        input.id = None;
        input.source_connection_id = Some(saved.id);
        let copy = repo.connection_upsert(input.clone(), "2026-01-03").unwrap();
        assert_eq!(
            repo.resolve_viewer_password(&copy).unwrap().as_deref(),
            Some(" secret ")
        );
        input.port = 65535;
        assert!(repo.connection_upsert(input.clone(), "2026-01-04").is_err());
        input.port = 47800;
        input.uulan.as_mut().unwrap().h264 = true;
        assert!(repo.connection_upsert(input, "2026-01-04").is_err());
    }

    #[test]
    fn vnc_connection_roundtrips_with_inline_password_secret() {
        let (repo, _db_path, _secrets) = temp_repository("vnc-roundtrip");

        let saved = repo
            .connection_upsert(
                ConnectionProfileInput {
                    id: Some("vnc-001".to_string()),
                    protocol: ConnectionProtocol::Vnc,
                    port: 5900,
                    username: "vncuser".to_string(),
                    vnc: Some(VncConnectionConfig {
                        performance: VncPerformanceConfig {
                            preset: VncPerformancePreset::LowBandwidth,
                            quality_level: Some(4),
                            compression_level: Some(6),
                        },
                        ..VncConnectionConfig::default()
                    }),
                    ..password_connection_input()
                },
                "2026-06-26T00:00:00+08:00",
            )
            .unwrap();

        assert_eq!(saved.protocol, ConnectionProtocol::Vnc);
        assert_eq!(saved.credential_mode, ConnectionCredentialMode::Inline);
        assert_eq!(saved.inline_auth_kind, Some(ConnectionAuthKind::Password));
        assert_eq!(
            saved.vnc.as_ref().map(|vnc| &vnc.performance.preset),
            Some(&VncPerformancePreset::LowBandwidth)
        );

        let loaded = repo.connection_get("vnc-001").unwrap().unwrap();
        assert_eq!(loaded.protocol, ConnectionProtocol::Vnc);
        assert_eq!(
            loaded
                .vnc
                .as_ref()
                .and_then(|vnc| vnc.performance.compression_level),
            Some(6)
        );
        assert_eq!(
            repo.resolve_viewer_password(&loaded).unwrap(),
            Some("secret".to_string())
        );
    }

    #[test]
    fn vnc_saved_password_credential_resolves_secret() {
        let (repo, _db_path, _secrets) = temp_repository("vnc-saved-password");
        let credential = repo
            .credential_upsert(password_credential_input(), "2026-06-26T00:00:00+08:00")
            .unwrap();
        let saved = repo
            .connection_upsert(
                ConnectionProfileInput {
                    id: Some("vnc-saved".to_string()),
                    protocol: ConnectionProtocol::Vnc,
                    port: 5900,
                    username: "vncuser".to_string(),
                    credential_mode: ConnectionCredentialMode::Saved,
                    credential_id: Some(credential.id),
                    inline_password: None,
                    inline_password_touched: false,
                    vnc: Some(VncConnectionConfig::default()),
                    ..password_connection_input()
                },
                "2026-06-26T00:01:00+08:00",
            )
            .unwrap();

        assert_eq!(saved.credential_mode, ConnectionCredentialMode::Saved);
        assert_eq!(
            repo.resolve_viewer_password(&saved).unwrap(),
            Some("secret".to_string())
        );
    }

    #[test]
    fn telnet_connection_roundtrips_runtime_config() {
        let (repo, _db_path, _secrets) = temp_repository("telnet-roundtrip");

        let saved = repo
            .connection_upsert(
                ConnectionProfileInput {
                    id: Some("telnet-001".to_string()),
                    protocol: ConnectionProtocol::Telnet,
                    host: "192.0.2.50".to_string(),
                    port: 23,
                    username: String::new(),
                    telnet: Some(TelnetConnectionConfig {
                        enter_mode: TelnetEnterMode::Lf,
                        backspace_mode: TelnetBackspaceMode::CtrlH,
                    }),
                    ..password_connection_input()
                },
                "2026-06-26T00:02:00+08:00",
            )
            .unwrap();

        assert_eq!(saved.protocol, ConnectionProtocol::Telnet);
        assert_eq!(saved.username, "");
        assert!(saved.inline_auth_kind.is_none());
        assert_eq!(
            saved.telnet.as_ref().map(|telnet| telnet.enter_mode),
            Some(TelnetEnterMode::Lf)
        );

        let loaded = repo.connection_get("telnet-001").unwrap().unwrap();
        assert_eq!(
            loaded.telnet.as_ref().map(|telnet| telnet.backspace_mode),
            Some(TelnetBackspaceMode::CtrlH)
        );
    }

    #[test]
    fn serial_connection_roundtrips_runtime_config() {
        let (repo, _db_path, _secrets) = temp_repository("serial-roundtrip");

        let saved = repo
            .connection_upsert(
                ConnectionProfileInput {
                    id: Some("serial-001".to_string()),
                    protocol: ConnectionProtocol::Serial,
                    host: "COM3".to_string(),
                    port: 1,
                    username: String::new(),
                    serial: Some(SerialConnectionConfig {
                        port_name: "COM7".to_string(),
                        baud_rate: 115_200,
                        parity: SerialParity::Even,
                        flow_control: SerialFlowControl::Hardware,
                        ..SerialConnectionConfig::default()
                    }),
                    ..password_connection_input()
                },
                "2026-06-26T00:03:00+08:00",
            )
            .unwrap();

        assert_eq!(saved.protocol, ConnectionProtocol::Serial);
        assert_eq!(saved.host, "COM7");
        assert_eq!(saved.port, 1);
        assert_eq!(saved.username, "");
        assert!(saved.inline_auth_kind.is_none());

        let loaded = repo.connection_get("serial-001").unwrap().unwrap();
        let serial = loaded.serial.as_ref().unwrap();
        assert_eq!(serial.port_name, "COM7");
        assert_eq!(serial.baud_rate, 115_200);
        assert_eq!(serial.parity, SerialParity::Even);
        assert_eq!(serial.flow_control, SerialFlowControl::Hardware);
    }

    #[test]
    fn rdp_saved_private_key_credential_is_rejected_at_resolution() {
        let (repo, _db_path, _secrets) = temp_repository("rdp-saved-private-key");
        let credential = repo
            .credential_upsert(
                crate::credentials::CredentialProfileInput {
                    id: Some("cred-key".to_string()),
                    name: Some("Key account".to_string()),
                    username: Some("administrator".to_string()),
                    kind: ConnectionAuthKind::PrivateKey,
                    password: None,
                    password_touched: false,
                    private_key_path: Some("~/.ssh/id_ed25519".to_string()),
                    private_key_passphrase: None,
                    private_key_passphrase_touched: false,
                    notes: None,
                },
                "2026-06-24T00:00:00+08:00",
            )
            .unwrap();
        let saved = repo
            .connection_upsert(
                ConnectionProfileInput {
                    id: Some("rdp-key".to_string()),
                    protocol: ConnectionProtocol::Rdp,
                    port: 3389,
                    username: "administrator".to_string(),
                    credential_mode: ConnectionCredentialMode::Saved,
                    credential_id: Some(credential.id),
                    inline_password: None,
                    inline_password_touched: false,
                    rdp: Some(RdpConnectionConfig::default()),
                    ..password_connection_input()
                },
                "2026-06-24T00:01:00+08:00",
            )
            .unwrap();

        let error = repo.resolve_rdp_connection_secret(&saved.id).unwrap_err();

        assert_eq!(error.code, "rdp_credential_kind_unsupported");
    }

    #[test]
    fn resolve_saved_connection_rejects_rdp_protocol() {
        let (repo, _db_path, _secrets) = temp_repository("rdp-resolve-guard");
        let saved = repo
            .connection_upsert(
                ConnectionProfileInput {
                    id: Some("rdp-guard".to_string()),
                    protocol: ConnectionProtocol::Rdp,
                    port: 3389,
                    username: "administrator".to_string(),
                    rdp: Some(RdpConnectionConfig::default()),
                    ..password_connection_input()
                },
                "2026-06-24T00:00:00+08:00",
            )
            .unwrap();

        let error = repo.resolve_saved_connection(&saved.id, None).unwrap_err();

        assert_eq!(error.code, "connection_protocol_unsupported");
    }

    #[test]
    fn credential_upsert_preserves_password_when_secret_not_touched() {
        let (repo, _db_path, _secrets) = temp_repository("credential-password-preserve");
        let saved = repo
            .credential_upsert(password_credential_input(), "2026-06-20T00:00:00+08:00")
            .unwrap();

        let updated = repo
            .credential_upsert(
                crate::credentials::CredentialProfileInput {
                    id: Some(saved.id.clone()),
                    name: Some("生产账号改名".to_string()),
                    password: None,
                    password_touched: false,
                    ..password_credential_input()
                },
                "2026-06-20T00:01:00+08:00",
            )
            .unwrap();
        let revealed = repo.credential_reveal_secret(&updated.id).unwrap();

        assert_eq!(updated.password, None);
        assert_eq!(revealed.kind, ConnectionAuthKind::Password);
        assert_eq!(revealed.password, Some("secret".to_string()));
        assert_eq!(revealed.private_key_passphrase, None);
    }

    #[test]
    fn credential_reveal_secret_returns_private_key_passphrase() {
        let (repo, _db_path, _secrets) = temp_repository("credential-private-key-reveal");
        let saved = repo
            .credential_upsert(
                crate::credentials::CredentialProfileInput {
                    id: Some("cred-key".to_string()),
                    name: Some("生产私钥".to_string()),
                    username: Some("deploy".to_string()),
                    kind: ConnectionAuthKind::PrivateKey,
                    password: None,
                    password_touched: false,
                    private_key_path: Some(" ~/.ssh/id_ed25519 ".to_string()),
                    private_key_passphrase: Some(" phrase ".to_string()),
                    private_key_passphrase_touched: true,
                    notes: None,
                },
                "2026-06-20T00:00:00+08:00",
            )
            .unwrap();

        let revealed = repo.credential_reveal_secret(&saved.id).unwrap();

        assert_eq!(revealed.kind, ConnectionAuthKind::PrivateKey);
        assert_eq!(revealed.password, None);
        assert_eq!(revealed.private_key_passphrase, Some("phrase".to_string()));
    }

    #[test]
    fn command_library_snippet_roundtrips_and_marks_used() {
        let (repo, _db_path, _secrets) = temp_repository("command-snippet-roundtrip");

        let saved = repo
            .command_snippet_upsert(
                crate::command_library::CommandSnippetInput {
                    id: Some("snippet-001".to_string()),
                    title: Some("磁盘".to_string()),
                    command: "df -h".to_string(),
                    description: Some("查看磁盘".to_string()),
                    group: Some("巡检".to_string()),
                    tags: vec!["linux".to_string(), " Linux ".to_string()],
                    favorite: true,
                },
                "2026-06-22T00:00:00+08:00",
            )
            .unwrap();
        let used = repo
            .command_snippet_mark_used(
                crate::command_library::CommandSnippetIdRequest {
                    id: saved.id.clone(),
                },
                "2026-06-22T00:01:00+08:00",
            )
            .unwrap();
        let snippets = repo.command_snippet_list().unwrap();

        assert_eq!(snippets.len(), 1);
        assert_eq!(snippets[0].group, "巡检");
        assert_eq!(snippets[0].tags, vec!["linux"]);
        assert_eq!(used.use_count, 1);
        assert_eq!(
            used.last_used_at.as_deref(),
            Some("2026-06-22T00:01:00+08:00")
        );
    }

    #[test]
    fn command_library_snippet_delete_reports_missing() {
        let (repo, _db_path, _secrets) = temp_repository("command-snippet-delete");

        let error = repo
            .command_snippet_delete(crate::command_library::CommandSnippetIdRequest {
                id: "missing".to_string(),
            })
            .unwrap_err();

        assert_eq!(error.code, "command_snippet_missing");
    }

    #[test]
    fn command_library_history_merges_duplicate_commands() {
        let (repo, _db_path, _secrets) = temp_repository("command-history-merge");

        let first = repo
            .command_history_record(
                crate::command_library::CommandHistoryRecordRequest {
                    command: "uptime".to_string(),
                    source: crate::command_library::CommandHistorySource::CommandSender,
                    target_count: 1,
                    append_enter: true,
                    scopes: Vec::new(),
                },
                "2026-06-22T00:00:00+08:00",
            )
            .unwrap();
        let second = repo
            .command_history_record(
                crate::command_library::CommandHistoryRecordRequest {
                    command: " uptime ".to_string(),
                    source: crate::command_library::CommandHistorySource::CommandSender,
                    target_count: 3,
                    append_enter: false,
                    scopes: Vec::new(),
                },
                "2026-06-22T00:01:00+08:00",
            )
            .unwrap();
        let history = repo
            .command_history_list(crate::command_library::CommandHistoryListRequest {
                limit: Some(10),
                scope: None,
            })
            .unwrap();

        assert_eq!(first.id, second.id);
        assert_eq!(second.use_count, 2);
        assert_eq!(second.target_count, 3);
        assert!(!second.append_enter);
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].last_used_at, "2026-06-22T00:01:00+08:00");
    }

    #[test]
    fn command_library_history_delete_and_clear() {
        let (repo, _db_path, _secrets) = temp_repository("command-history-delete-clear");
        let first = repo
            .command_history_record(
                crate::command_library::CommandHistoryRecordRequest {
                    command: "whoami".to_string(),
                    source: crate::command_library::CommandHistorySource::CommandSender,
                    target_count: 1,
                    append_enter: true,
                    scopes: Vec::new(),
                },
                "2026-06-22T00:00:00+08:00",
            )
            .unwrap();
        let _second = repo
            .command_history_record(
                crate::command_library::CommandHistoryRecordRequest {
                    command: "pwd".to_string(),
                    source: crate::command_library::CommandHistorySource::CommandSender,
                    target_count: 1,
                    append_enter: true,
                    scopes: Vec::new(),
                },
                "2026-06-22T00:01:00+08:00",
            )
            .unwrap();

        repo.command_history_delete(crate::command_library::CommandHistoryIdRequest {
            id: first.id,
        })
        .unwrap();
        let history = repo
            .command_history_list(crate::command_library::CommandHistoryListRequest {
                limit: Some(10),
                scope: None,
            })
            .unwrap();
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].command, "pwd");

        repo.command_history_clear().unwrap();
        let history = repo
            .command_history_list(crate::command_library::CommandHistoryListRequest {
                limit: Some(10),
                scope: None,
            })
            .unwrap();
        assert!(history.is_empty());
    }

    #[test]
    fn command_library_history_filters_by_scope() {
        let (repo, _db_path, _secrets) = temp_repository("command-history-scope");

        repo.command_history_record(
            crate::command_library::CommandHistoryRecordRequest {
                command: "global-only".to_string(),
                source: crate::command_library::CommandHistorySource::CommandSender,
                target_count: 1,
                append_enter: true,
                scopes: Vec::new(),
            },
            "2026-06-22T00:00:00+08:00",
        )
        .unwrap();
        repo.command_history_record(
            crate::command_library::CommandHistoryRecordRequest {
                command: "uptime".to_string(),
                source: crate::command_library::CommandHistorySource::CommandSender,
                target_count: 2,
                append_enter: true,
                scopes: vec![
                    crate::command_library::CommandHistoryScope {
                        scope_kind: crate::command_library::CommandHistoryScopeKind::SshConnection,
                        scope_id: "ssh-001".to_string(),
                    },
                    crate::command_library::CommandHistoryScope {
                        scope_kind: crate::command_library::CommandHistoryScopeKind::LocalProfile,
                        scope_id: "profile-pwsh".to_string(),
                    },
                ],
            },
            "2026-06-22T00:01:00+08:00",
        )
        .unwrap();
        repo.command_history_record(
            crate::command_library::CommandHistoryRecordRequest {
                command: "pwd".to_string(),
                source: crate::command_library::CommandHistorySource::TerminalInput,
                target_count: 1,
                append_enter: true,
                scopes: vec![crate::command_library::CommandHistoryScope {
                    scope_kind: crate::command_library::CommandHistoryScopeKind::SshConnection,
                    scope_id: "ssh-002".to_string(),
                }],
            },
            "2026-06-22T00:02:00+08:00",
        )
        .unwrap();

        let ssh_one = repo
            .command_history_list(crate::command_library::CommandHistoryListRequest {
                limit: Some(10),
                scope: Some(crate::command_library::CommandHistoryScope {
                    scope_kind: crate::command_library::CommandHistoryScopeKind::SshConnection,
                    scope_id: "ssh-001".to_string(),
                }),
            })
            .unwrap();
        let local_pwsh = repo
            .command_history_list(crate::command_library::CommandHistoryListRequest {
                limit: Some(10),
                scope: Some(crate::command_library::CommandHistoryScope {
                    scope_kind: crate::command_library::CommandHistoryScopeKind::LocalProfile,
                    scope_id: "profile-pwsh".to_string(),
                }),
            })
            .unwrap();
        let all = repo
            .command_history_list(crate::command_library::CommandHistoryListRequest {
                limit: Some(10),
                scope: None,
            })
            .unwrap();

        assert_eq!(ssh_one.len(), 1);
        assert_eq!(ssh_one[0].command, "uptime");
        assert_eq!(local_pwsh.len(), 1);
        assert_eq!(local_pwsh[0].command, "uptime");
        assert_eq!(all.len(), 3);
        assert!(all.iter().any(|entry| entry.command == "global-only"));
    }

    fn password_connection_input() -> ConnectionProfileInput {
        ConnectionProfileInput {
            id: Some("conn-001".to_string()),
            source_connection_id: None,
            protocol: ConnectionProtocol::Ssh,
            name: Some("生产".to_string()),
            group: Some("默认".to_string()),
            host: " example.com ".to_string(),
            port: 22,
            username: " root ".to_string(),
            credential_mode: ConnectionCredentialMode::Inline,
            credential_id: None,
            inline_auth_kind: Some(ConnectionAuthKind::Password),
            inline_password: Some(" secret ".to_string()),
            inline_password_touched: true,
            inline_private_key_path: None,
            inline_private_key_passphrase: None,
            inline_private_key_passphrase_touched: false,
            prompt_auth_kind: None,
            proxy: ConnectionProxyConfig::default(),
            jump: ConnectionJumpConfig::default(),
            advanced: ConnectionAdvancedConfig::default(),
            rdp: None,
            vnc: None,
            uulan: None,
            telnet: None,
            serial: None,
            notes: None,
            is_favorite: None,
            last_connected_at: None,
            remote_os_id: None,
            remote_os_name: None,
            remote_os_version: None,
            auth_kind: None,
            password: None,
            private_key_path: None,
            private_key_passphrase: None,
        }
    }

    fn password_credential_input() -> crate::credentials::CredentialProfileInput {
        crate::credentials::CredentialProfileInput {
            id: Some("cred-001".to_string()),
            name: Some("生产账号".to_string()),
            username: Some("deploy".to_string()),
            kind: ConnectionAuthKind::Password,
            password: Some(" secret ".to_string()),
            password_touched: true,
            private_key_path: None,
            private_key_passphrase: None,
            private_key_passphrase_touched: false,
            notes: None,
        }
    }
    fn temp_repository(
        name: &str,
    ) -> (
        StorageRepository,
        std::path::PathBuf,
        Arc<InMemorySecretStore>,
    ) {
        let root =
            std::env::temp_dir().join(format!("mxterm-repo-{name}-{}", uuid::Uuid::new_v4()));
        let db_path = root.join("mxterm.db");
        let secrets = Arc::new(InMemorySecretStore::default());
        let repo = StorageRepository::open(db_path.clone(), secrets.clone()).unwrap();
        (repo, db_path, secrets)
    }
}
