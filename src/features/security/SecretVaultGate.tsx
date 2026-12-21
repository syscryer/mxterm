import { t } from "../../shared/i18n/language";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Eye, EyeOff, Loader2, LockKeyhole } from "lucide-react";

import type { SecretVaultStatus } from "../../shared/tauri/commands";

interface SecretVaultGateProps {
  error: string | null;
  loading: boolean;
  onUnlock: (masterPassword: string) => Promise<SecretVaultStatus | null>;
  status: SecretVaultStatus;
  unlocking: boolean;
}

export function SecretVaultGate({
  error,
  loading,
  onUnlock,
  status,
  unlocking,
}: SecretVaultGateProps) {
  const [masterPassword, setMasterPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const title = status.initialized ? t("解锁加密保险库", "Unlock vault") : t("创建加密保险库", "Create encrypted vault");
  const buttonLabel = status.initialized ? t("解锁", "Unlock") : t("创建并解锁", "Create and unlock");

  useEffect(() => {
    if (!loading) {
      inputRef.current?.focus();
    }
  }, [loading]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = masterPassword.trim();
    if (!password) {
      setLocalError(t("请输入安全密码。", "Enter your master password."));
      return;
    }

    setLocalError(null);
    const nextStatus = await onUnlock(password);
    if (nextStatus?.unlocked) {
      setMasterPassword("");
    }
  }

  return (
    <div className="vault-gate-overlay" role="presentation">
      <form className="vault-gate-panel" onSubmit={handleSubmit} aria-label={title}>
        <header className="vault-gate-head">
          <span className="vault-gate-icon" aria-hidden="true">
            <LockKeyhole className="ui-icon" />
          </span>
          <span>
            <strong>{title}</strong>
            <small>{t("保存的 SSH 密码和私钥口令会写入本机加密文件。", "Saved SSH passwords and key passphrases are encrypted on this device.")}</small>
          </span>
        </header>

        {loading ? (
          <div className="vault-gate-loading" aria-live="polite">
            <Loader2 className="ui-icon spinning" />
            <span>{t("正在读取保险库状态...", "Reading vault status…")}</span>
          </div>
        ) : (
          <label className="vault-gate-field">
            <span>{t("安全密码", "Master password")}</span>
            <span className="vault-gate-secret-field">
              <input
                ref={inputRef}
                value={masterPassword}
                type={showPassword ? "text" : "password"}
                autoComplete={status.initialized ? "current-password" : "new-password"}
                onChange={(event) => setMasterPassword(event.target.value)}
              />
              <button
                type="button"
                aria-label={showPassword ? t("隐藏安全密码", "Hide master password") : t("显示安全密码", "Show master password")}
                onClick={() => setShowPassword((visible) => !visible)}
              >
                {showPassword ? <EyeOff className="ui-icon" /> : <Eye className="ui-icon" />}
              </button>
            </span>
          </label>
        )}

        <p className="vault-gate-note">{t("忘记安全密码后无法恢复已保存的密码和口令。", "If you forget your master password, saved passwords and passphrases cannot be recovered.")}</p>

        {localError || error ? (
          <p className="vault-gate-error" role="alert">
            {localError || error}
          </p>
        ) : null}

        <footer className="vault-gate-actions">
          <button className="primary-button" type="submit" disabled={loading || unlocking}>
            {unlocking ? <Loader2 className="ui-icon spinning" /> : null}
            {buttonLabel}
          </button>
        </footer>
      </form>
    </div>
  );
}
