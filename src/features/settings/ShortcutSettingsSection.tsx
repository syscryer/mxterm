import { t, getLanguage } from "../../shared/i18n/language";
import { useMemo, useState, type KeyboardEvent } from "react";
import { Keyboard, Pencil, RotateCcw, Search, X } from "lucide-react";

import { Keybinding } from "../../shared/ui/Keybinding";
import {
  defaultShortcutBindings,
  resolveShortcutBinding,
  shortcutActions,
  shortcutCategories,
} from "../shortcuts/shortcutRegistry";
import {
  normalizeShortcutBinding,
  shortcutBindingFromKeyboardEvent,
} from "../shortcuts/shortcutKeys";
import {
  findShortcutConflicts,
  validateShortcutBinding,
} from "../shortcuts/shortcutValidation";
import type { ShortcutAction } from "../shortcuts/shortcutTypes";
import type { ShortcutSettings } from "./settingsTypes";

interface ShortcutSettingsSectionProps {
  settings: ShortcutSettings;
  onUpdate: (update: Partial<ShortcutSettings>) => void;
}

export function ShortcutSettingsSection({
  settings,
  onUpdate,
}: ShortcutSettingsSectionProps) {
  const [query, setQuery] = useState("");
  const [editingActionId, setEditingActionId] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const normalizedQuery = query.trim().toLowerCase();
  const currentBindings = settings.bindings;
  const filteredActions = useMemo(
    () =>
      shortcutActions.filter((action) => {
        if (!normalizedQuery) {
          return true;
        }
        const binding = resolveShortcutBinding(currentBindings, action);
        const category = shortcutCategories.find((item) => item.id === action.category);
        return [action.label, action.description, binding || "", category?.label || ""]
          .join(" ")
          .toLowerCase()
          .includes(normalizedQuery);
      }),
    [getLanguage(), currentBindings, normalizedQuery],
  );

  function updateBinding(action: ShortcutAction, binding: string | null) {
    onUpdate({
      bindings: {
        ...currentBindings,
        [action.id]: binding,
      },
    });
  }

  function resetAll() {
    setEditingActionId(null);
    setLocalError(null);
    onUpdate({ bindings: { ...defaultShortcutBindings } });
  }

  function clearBinding(action: ShortcutAction) {
    setEditingActionId(null);
    setLocalError(null);
    updateBinding(action, null);
  }

  function commitBinding(action: ShortcutAction, rawBinding: string) {
    const normalized = normalizeShortcutBinding(rawBinding);
    const validation = validateShortcutBinding(normalized);
    if (!validation.valid) {
      setLocalError(validation.message || t("快捷键不可用。", "Shortcut unavailable."));
      return;
    }

    const nextBindings = {
      ...currentBindings,
      [action.id]: normalized,
    };
    const conflict = findShortcutConflicts(nextBindings).find((item) =>
      item.actionIds.includes(action.id),
    );
    if (conflict) {
      const conflictAction = shortcutActions.find(
        (item) => item.id !== action.id && conflict.actionIds.includes(item.id),
      );
      setLocalError(
        conflictAction
          ? t("与“{0}”冲突。", "Conflicts with “{0}”.", conflictAction.label)
          : t("与其他快捷键冲突。", "Conflicts with another shortcut."),
      );
      return;
    }

    setLocalError(null);
    setEditingActionId(null);
    onUpdate({ bindings: nextBindings });
  }

  function handleCaptureKeyDown(action: ShortcutAction, event: KeyboardEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();

    if (event.key === "Escape") {
      setEditingActionId(null);
      setLocalError(null);
      return;
    }

    if (event.key === "Backspace" || event.key === "Delete") {
      clearBinding(action);
      return;
    }

    const binding = shortcutBindingFromKeyboardEvent(event.nativeEvent);
    if (!binding) {
      return;
    }
    commitBinding(action, binding);
  }

  return (
    <section className="settings-page-section">
      <header className="settings-section-head settings-section-head-row">
        <div>
          <h1>{t("快捷键", "Shortcuts")}</h1>
          <p>{t("管理 MXterm 应用内快捷键，不影响系统级热键。", "Customize MXterm shortcuts without changing system hotkeys.")}</p>
        </div>
        <button className="settings-action-button" type="button" onClick={resetAll}>
          <RotateCcw className="ui-icon" aria-hidden="true" />
          <span>{t("恢复默认", "Reset defaults")}</span>
        </button>
      </header>

      <div className="shortcut-toolbar">
        <label className="shortcut-search" aria-label={t("搜索快捷键", "Search shortcuts")}>
          <Search className="ui-icon" aria-hidden="true" />
          <input
            value={query}
            placeholder={t("搜索动作或快捷键", "Search actions or keys")}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </label>
      </div>

      {shortcutCategories.map((category) => {
        const actions = filteredActions.filter((action) => action.category === category.id);
        if (actions.length === 0) {
          return null;
        }

        return (
          <section className="settings-panel shortcut-group" key={category.id}>
            <div className="shortcut-group-title">
              <Keyboard className="ui-icon" aria-hidden="true" />
              <span>{category.label}</span>
            </div>
            <div className="shortcut-list">
              {actions.map((action) => {
                const binding = resolveShortcutBinding(currentBindings, action);
                const editing = editingActionId === action.id;
                return (
                  <div className="shortcut-row" key={action.id}>
                    <div className="shortcut-row-copy">
                      <strong>{action.label}</strong>
                      <small>{action.description}</small>
                    </div>
                    <div className="shortcut-row-control">
                      {editing ? (
                        <button
                          autoFocus
                          className="shortcut-capture-button"
                          type="button"
                          onBlur={() => {
                            setEditingActionId(null);
                            setLocalError(null);
                          }}
                          onKeyDown={(event) => handleCaptureKeyDown(action, event)}
                        >
                          {t("按下新的快捷键", "Press new shortcut")}
                        </button>
                      ) : (
                        <Keybinding value={binding} />
                      )}
                      <button
                        className="settings-action-button shortcut-icon-action"
                        type="button"
                        aria-label={t("编辑{0}快捷键", "Edit shortcut for {0}", action.label)}
                        onClick={() => {
                          setEditingActionId(action.id);
                          setLocalError(null);
                        }}
                      >
                        <Pencil className="ui-icon" aria-hidden="true" />
                      </button>
                      <button
                        className="settings-action-button shortcut-icon-action"
                        type="button"
                        aria-label={t("清空{0}快捷键", "Clear shortcut for {0}", action.label)}
                        disabled={!binding}
                        onClick={() => clearBinding(action)}
                      >
                        <X className="ui-icon" aria-hidden="true" />
                      </button>
                    </div>
                    {editing && localError ? (
                      <small className="shortcut-row-error">{localError}</small>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}

      {filteredActions.length === 0 ? (
        <div className="settings-panel shortcut-empty">
          {t("没有匹配的快捷键。", "No matching shortcuts.")}
        </div>
      ) : null}

      <p className="settings-note">
        {t("当前仅管理应用内快捷键。终端聚焦时，普通 Shell 快捷键会继续交给终端处理。", "These shortcuts apply inside MXterm. Common shell shortcuts still go to the focused terminal.")}
      </p>
    </section>
  );
}
