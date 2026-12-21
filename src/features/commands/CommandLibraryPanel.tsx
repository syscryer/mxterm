import { t } from "../../shared/i18n/language";
import * as ContextMenu from "@radix-ui/react-context-menu";
import { useMemo, useState } from "react";
import {
  ChevronRight,
  Clock3,
  Copy,
  CornerDownLeft,
  Folder,
  FolderPlus,
  FolderOpen,
  Pencil,
  Play,
  Plus,
  Search,
  Star,
  Trash2,
} from "lucide-react";

import { AppSelect } from "../../shared/ui/AppSelect";
import { Tooltip } from "../../shared/ui/Tooltip";
import type { CommandHistoryEntry, CommandSnippet } from "./commandLibraryTypes";
import { formatCommandLibraryTime } from "./commandLibraryTime";

type CommandLibraryMode = "snippets" | "history";

export interface CommandHistoryScopeOption {
  badge?: string;
  label: string;
  value: string;
}

interface CommandLibraryPanelProps {
  activeHistoryId: string | null;
  activeSnippetId: string | null;
  error?: string | null;
  historyEntries: CommandHistoryEntry[];
  historyScopeOptions: CommandHistoryScopeOption[];
  historyScopeValue: string;
  loading?: boolean;
  groups?: string[];
  snippets: CommandSnippet[];
  unavailableReason?: string | null;
  onClearHistory: () => void;
  onCopyHistory: (entry: CommandHistoryEntry) => void;
  onCopySnippet: (snippet: CommandSnippet) => void;
  onCreateGroup: () => void;
  onCreateSnippet: (group?: string) => void;
  onDeleteGroup: (groupName: string) => void;
  onDeleteHistory: (entry: CommandHistoryEntry) => void;
  onDeleteSnippet: (snippet: CommandSnippet) => void;
  onEditSnippet: (snippet: CommandSnippet) => void;
  onHistoryToSnippet: (entry: CommandHistoryEntry) => void;
  onHistoryScopeChange: (value: string) => void;
  onInsertHistory: (entry: CommandHistoryEntry) => void;
  onInsertSnippet: (snippet: CommandSnippet) => void;
  onRenameGroup: (groupName: string) => void;
  onRunHistory: (entry: CommandHistoryEntry) => void;
  onRunSnippet: (snippet: CommandSnippet) => void;
}

interface SnippetGroupNode {
  name: string;
  snippets: CommandSnippet[];
}

interface SnippetTree {
  groups: SnippetGroupNode[];
  rootSnippets: CommandSnippet[];
}

const rootSnippetGroupLabel = "根目录";
const legacyUngroupedSnippetGroup = "未分组";

export function CommandLibraryPanel({
  activeHistoryId,
  activeSnippetId,
  error,
  groups = [],
  historyEntries,
  historyScopeOptions,
  historyScopeValue,
  loading = false,
  snippets,
  unavailableReason,
  onClearHistory,
  onCopyHistory,
  onCopySnippet,
  onCreateGroup,
  onCreateSnippet,
  onDeleteGroup,
  onDeleteHistory,
  onDeleteSnippet,
  onEditSnippet,
  onHistoryToSnippet,
  onHistoryScopeChange,
  onInsertHistory,
  onInsertSnippet,
  onRenameGroup,
  onRunHistory,
  onRunSnippet,
}: CommandLibraryPanelProps) {
  const [mode, setMode] = useState<CommandLibraryMode>("snippets");
  const [query, setQuery] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const normalizedQuery = query.trim().toLowerCase();
  const disabled = Boolean(unavailableReason);

  const snippetTree = useMemo(() => buildSnippetTree(snippets, groups, normalizedQuery), [
    groups,
    normalizedQuery,
    snippets,
  ]);
  const filteredHistoryEntries = useMemo(
    () => historyEntries.filter((entry) => historyMatchesQuery(entry, normalizedQuery)),
    [historyEntries, normalizedQuery],
  );

  const toggleSnippetGroup = (groupName: string) => {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (next.has(groupName)) {
        next.delete(groupName);
      } else {
        next.add(groupName);
      }
      return next;
    });
  };

  const renderSnippetRow = (snippet: CommandSnippet, nested = false) => (
    <ContextMenu.Root key={snippet.id}>
      <ContextMenu.Trigger asChild>
        <article
          className={`command-library-snippet-row ${nested ? "nested" : "root"} ${
            activeSnippetId === snippet.id ? "active" : ""
          }`}
        >
          <div className="command-library-snippet-main">
            <span className="command-library-snippet-title">
              {snippet.favorite ? (
                <Star className="ui-icon filled" aria-hidden="true" />
              ) : null}
              <strong title={snippet.title}>{snippet.title}</strong>
            </span>
            <code title={snippet.command}>{firstCommandLine(snippet.command)}</code>
            <small>
              {t("使用", "Used ")} {snippet.use_count.toString()} {t("次 ·", " times ·")}{" "}
              {formatCommandLibraryTime(snippet.last_used_at || snippet.updated_at)}
              {snippet.description ? ` · ${snippet.description}` : ""}
            </small>
          </div>
          <div className="command-library-row-actions">
            <Tooltip label={t("复制命令", "Copy command")}>
              <button
                className="command-library-icon-button"
                type="button"
                aria-label={t("复制片段 {0}", "Copy snippet {0}", snippet.title)}
                onClick={() => onCopySnippet(snippet)}
              >
                <Copy className="ui-icon" aria-hidden="true" />
              </button>
            </Tooltip>
            <Tooltip label={t("插入到命令操作台", "Insert into command bar")}>
              <button
                className="command-library-icon-button"
                type="button"
                aria-label={t("插入片段 {0}", "Insert snippet {0}", snippet.title)}
                onClick={() => onInsertSnippet(snippet)}
              >
                <CornerDownLeft className="ui-icon" aria-hidden="true" />
              </button>
            </Tooltip>
            <Tooltip label={t("发送到终端", "Send to terminal")}>
              <button
                className="command-library-icon-button primary"
                type="button"
                aria-label={t("发送片段 {0} 到终端", "Send snippet {0} to terminal", snippet.title)}
                disabled={disabled}
                onClick={() => onRunSnippet(snippet)}
              >
                <Play className="ui-icon" aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
        </article>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="context-menu-content">
          <ContextMenu.Item className="context-menu-item" onSelect={() => onCopySnippet(snippet)}>
            <Copy className="ui-icon" aria-hidden="true" />
            <span>{t("复制命令", "Copy command")}</span>
          </ContextMenu.Item>
          <ContextMenu.Item className="context-menu-item" onSelect={() => onInsertSnippet(snippet)}>
            <CornerDownLeft className="ui-icon" aria-hidden="true" />
            <span>{t("插入到命令操作台", "Insert into command bar")}</span>
          </ContextMenu.Item>
          <ContextMenu.Item
            className="context-menu-item"
            disabled={disabled}
            onSelect={() => onRunSnippet(snippet)}
          >
            <Play className="ui-icon" aria-hidden="true" />
            <span>{t("发送到终端", "Send to terminal")}</span>
          </ContextMenu.Item>
          <ContextMenu.Separator className="context-menu-separator" />
          <ContextMenu.Item
            className="context-menu-item"
            disabled={disabled}
            onSelect={() => onEditSnippet(snippet)}
          >
            <Pencil className="ui-icon" aria-hidden="true" />
            <span>{t("编辑片段", "Edit snippet")}</span>
          </ContextMenu.Item>
          <ContextMenu.Item
            className="context-menu-item danger"
            disabled={disabled}
            onSelect={() => onDeleteSnippet(snippet)}
          >
            <Trash2 className="ui-icon" aria-hidden="true" />
            <span>{t("删除片段", "Delete snippet")}</span>
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );

  const snippetVisibleCount =
    snippetTree.rootSnippets.length +
    snippetTree.groups.reduce((count, group) => count + group.snippets.length, 0);
  const hasSnippetTreeRows = snippetVisibleCount > 0 || snippetTree.groups.length > 0;
  const visibleCount = mode === "snippets" ? snippetVisibleCount : filteredHistoryEntries.length;
  const scopeSelectOptions = historyScopeOptions.map((option) => ({
    value: option.value,
    label: (
      <span className="command-library-scope-option">
        {option.badge ? <em>{option.badge}</em> : null}
        <span>{option.label}</span>
      </span>
    ),
  }));

  return (
    <section className="command-library-tool" aria-label={t("命令", "Commands")}>
      <header className="command-library-tool-head">
        <div className="command-library-tool-title">
          <strong>{t("命令", "Commands")}</strong>
          <span>{mode === "snippets" ? t("片段按文件夹分组管理", "Organize snippets in folders") : t("主动发送与可选终端输入历史", "Sent commands and optional terminal history")}</span>
        </div>
        <div className="command-library-mode-tabs" aria-label={t("命令视图", "Command view")}>
          <button
            className={mode === "snippets" ? "active" : ""}
            type="button"
            onClick={() => setMode("snippets")}
          >
            {t("片段", "Snippets")}
          </button>
          <button
            className={mode === "history" ? "active" : ""}
            type="button"
            onClick={() => setMode("history")}
          >
            {t("历史", "History")}
          </button>
        </div>
      </header>

      <div className="command-library-search-row">
        <label className="command-library-search">
          <Search className="ui-icon" aria-hidden="true" />
          <input
            aria-label={t("搜索命令", "Search commands")}
            placeholder={mode === "snippets" ? t("搜索片段名称、命令、说明", "Search name, command or description") : t("搜索历史命令", "Search history")}
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </label>
        <span className="command-library-count">
          {loading ? t("加载中", "Loading") : t("{0} 条", "{0} items", visibleCount.toString())}
        </span>
      </div>

      {error || unavailableReason ? (
        <div className="command-library-inline-error" role="status">
          {unavailableReason || error}
        </div>
      ) : null}

      {mode === "snippets" ? (
        <div className="command-library-snippet-workbench">
          <div className="command-library-snippet-list" aria-label={t("命令片段", "Command snippets")}>
            <div className="command-library-list-head">
              <span>{t("片段库", "Library")}</span>
              <div className="command-library-list-actions">
                <button
                  className="command-library-mini-button primary"
                  type="button"
                  disabled={disabled}
                  onClick={() => onCreateSnippet()}
                >
                  <Plus className="ui-icon" aria-hidden="true" />
                  <span>{t("命令", "Snippet")}</span>
                </button>
                <button
                  className="command-library-mini-button"
                  type="button"
                  disabled={disabled}
                  onClick={onCreateGroup}
                >
                  <FolderPlus className="ui-icon" aria-hidden="true" />
                  <span>{t("分组", "Group")}</span>
                </button>
              </div>
            </div>
            {!hasSnippetTreeRows ? (
              <p className="command-library-empty">
                {loading ? t("正在加载命令片段...", "Loading snippets…") : t("暂无匹配片段。", "No matching snippets.")}
              </p>
            ) : (
              <div className="command-library-snippet-tree">
                {snippetTree.rootSnippets.length > 0 ? (
                  <div className="command-library-snippet-root" aria-label={t(rootSnippetGroupLabel, "Root")}>
                    {snippetTree.rootSnippets.map((snippet) => renderSnippetRow(snippet))}
                  </div>
                ) : null}
                {snippetTree.groups.map((group) => (
                  <section
                    className={`command-library-snippet-group ${
                      collapsedGroups.has(group.name) ? "collapsed" : ""
                    }`}
                    key={group.name}
                  >
                    <ContextMenu.Root>
                      <ContextMenu.Trigger asChild>
                        <button
                          className="command-library-snippet-group-head"
                          type="button"
                          aria-expanded={!collapsedGroups.has(group.name)}
                          onClick={() => toggleSnippetGroup(group.name)}
                        >
                          <span className="command-library-snippet-group-title">
                            <ChevronRight className="ui-icon command-library-chevron" aria-hidden="true" />
                            {collapsedGroups.has(group.name) ? (
                              <Folder className="ui-icon command-library-folder-icon" aria-hidden="true" />
                            ) : (
                              <FolderOpen className="ui-icon command-library-folder-icon" aria-hidden="true" />
                            )}
                            <strong title={group.name}>{group.name}</strong>
                          </span>
                          <span className="command-library-snippet-group-count">
                            {group.snippets.length.toString()}
                          </span>
                        </button>
                      </ContextMenu.Trigger>
                      <ContextMenu.Portal>
                        <ContextMenu.Content className="context-menu-content">
                          <ContextMenu.Item
                            className="context-menu-item"
                            disabled={disabled}
                            onSelect={() => onCreateSnippet(group.name)}
                          >
                            <Plus className="ui-icon" aria-hidden="true" />
                            <span>{t("新建命令到此分组", "New command in this group")}</span>
                          </ContextMenu.Item>
                          <ContextMenu.Item
                            className="context-menu-item"
                            disabled={disabled}
                            onSelect={() => onRenameGroup(group.name)}
                          >
                            <Pencil className="ui-icon" aria-hidden="true" />
                            <span>{t("重命名分组", "Rename group")}</span>
                          </ContextMenu.Item>
                          <ContextMenu.Separator className="context-menu-separator" />
                          <ContextMenu.Item
                            className="context-menu-item danger"
                            disabled={disabled}
                            onSelect={() => onDeleteGroup(group.name)}
                          >
                            <Trash2 className="ui-icon" aria-hidden="true" />
                            <span>{t("删除分组", "Delete group")}</span>
                          </ContextMenu.Item>
                        </ContextMenu.Content>
                      </ContextMenu.Portal>
                    </ContextMenu.Root>
                    {collapsedGroups.has(group.name) ? null : (
                      <div className="command-library-snippet-children">
                        {group.snippets.length === 0 ? (
                          <p className="command-library-group-empty">{t("空分组", "Empty group")}</p>
                        ) : (
                          group.snippets.map((snippet) => renderSnippetRow(snippet, true))
                        )}
                      </div>
                    )}
                  </section>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="command-library-history-view">
          <div className="command-library-list-head">
            <div className="command-library-list-actions">
              <AppSelect
                ariaLabel={t("历史范围", "History scope")}
                className="command-library-scope-select"
                menuMinWidth={190}
                options={scopeSelectOptions}
                value={historyScopeValue}
                onChange={onHistoryScopeChange}
              />
              <button
                className="command-library-mini-button"
                type="button"
                disabled={disabled || historyEntries.length === 0}
                onClick={onClearHistory}
              >
                <Trash2 className="ui-icon" aria-hidden="true" />
                <span>{t("清空全部", "Clear all")}</span>
              </button>
            </div>
          </div>
          {filteredHistoryEntries.length === 0 ? (
            <p className="command-library-empty">
              {loading ? t("正在加载历史命令...", "Loading history…") : t("暂无匹配历史。", "No matching commands.")}
            </p>
          ) : (
            <div className="command-library-history-list">
              {filteredHistoryEntries.map((entry) => (
                <ContextMenu.Root key={entry.id}>
                  <ContextMenu.Trigger asChild>
                    <article
                      className={`command-library-history-row ${
                        activeHistoryId === entry.id ? "active" : ""
                      }`}
                    >
                      <div className="command-library-history-main">
                        <code title={entry.command}>{entry.command}</code>
                        <span>
                          <em className="command-library-source-badge">
                            {historySourceLabel(entry.source)}
                          </em>
                          <Clock3 className="ui-icon" aria-hidden="true" />
                          {t("使用", "Used ")} {entry.use_count.toString()} {t("次 ·", " times ·")} {formatCommandLibraryTime(entry.last_used_at)}
                        </span>
                      </div>
                      <div className="command-library-history-actions">
                        <Tooltip label={t("复制命令", "Copy command")}>
                          <button
                            className="command-library-icon-button"
                            type="button"
                            aria-label={t("复制历史命令", "Copy command from history")}
                            onClick={() => onCopyHistory(entry)}
                          >
                            <Copy className="ui-icon" aria-hidden="true" />
                          </button>
                        </Tooltip>
                        <Tooltip label={t("插入到命令操作台", "Insert into command bar")}>
                          <button
                            className="command-library-icon-button"
                            type="button"
                            aria-label={t("插入历史命令", "Insert command from history")}
                            onClick={() => onInsertHistory(entry)}
                          >
                            <CornerDownLeft className="ui-icon" aria-hidden="true" />
                          </button>
                        </Tooltip>
                        <Tooltip label={t("发送到终端", "Send to terminal")}>
                          <button
                            className="command-library-icon-button primary"
                            type="button"
                            aria-label={t("发送历史命令到终端", "Send command to terminal")}
                            disabled={disabled}
                            onClick={() => onRunHistory(entry)}
                          >
                            <Play className="ui-icon" aria-hidden="true" />
                          </button>
                        </Tooltip>
                      </div>
                    </article>
                  </ContextMenu.Trigger>
                  <ContextMenu.Portal>
                    <ContextMenu.Content className="context-menu-content">
                      <ContextMenu.Item className="context-menu-item" onSelect={() => onCopyHistory(entry)}>
                        <Copy className="ui-icon" aria-hidden="true" />
                        <span>{t("复制命令", "Copy command")}</span>
                      </ContextMenu.Item>
                      <ContextMenu.Item className="context-menu-item" onSelect={() => onInsertHistory(entry)}>
                        <CornerDownLeft className="ui-icon" aria-hidden="true" />
                        <span>{t("插入到命令操作台", "Insert into command bar")}</span>
                      </ContextMenu.Item>
                      <ContextMenu.Item
                        className="context-menu-item"
                        disabled={disabled}
                        onSelect={() => onRunHistory(entry)}
                      >
                        <Play className="ui-icon" aria-hidden="true" />
                        <span>{t("发送到终端", "Send to terminal")}</span>
                      </ContextMenu.Item>
                      <ContextMenu.Separator className="context-menu-separator" />
                      <ContextMenu.Item
                        className="context-menu-item"
                        disabled={disabled}
                        onSelect={() => onHistoryToSnippet(entry)}
                      >
                        <Plus className="ui-icon" aria-hidden="true" />
                        <span>{t("存为片段", "Save as snippet")}</span>
                      </ContextMenu.Item>
                      <ContextMenu.Item
                        className="context-menu-item danger"
                        disabled={disabled}
                        onSelect={() => onDeleteHistory(entry)}
                      >
                        <Trash2 className="ui-icon" aria-hidden="true" />
                        <span>{t("删除历史命令", "Delete command from history")}</span>
                      </ContextMenu.Item>
                    </ContextMenu.Content>
                  </ContextMenu.Portal>
                </ContextMenu.Root>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function buildSnippetTree(
  snippets: CommandSnippet[],
  explicitGroups: string[],
  normalizedQuery: string,
): SnippetTree {
  const rootSnippets: CommandSnippet[] = [];
  const groups = new Map<string, CommandSnippet[]>();
  explicitGroups.forEach((groupName) => {
    const normalizedGroup = normalizeSnippetGroupName(groupName);
    if (normalizedGroup) {
      groups.set(normalizedGroup, []);
    }
  });

  snippets.forEach((snippet) => {
    if (!snippetMatchesQuery(snippet, normalizedQuery)) {
      return;
    }
    const group = normalizeSnippetGroupName(snippet.group);
    if (!group) {
      rootSnippets.push(snippet);
      return;
    }
    const groupSnippets = groups.get(group) || [];
    groupSnippets.push(snippet);
    groups.set(group, groupSnippets);
  });

  const visibleGroups = Array.from(groups.entries())
    .filter(([, groupSnippets]) => groupSnippets.length > 0 || !normalizedQuery)
    .map(([name, groupSnippets]) => ({ name, snippets: groupSnippets }))
    .sort((left, right) => left.name.localeCompare(right.name, "zh-Hans"));

  return { groups: visibleGroups, rootSnippets };
}

function normalizeSnippetGroupName(group?: string | null) {
  const normalizedGroup = group?.trim() || "";
  return normalizedGroup === legacyUngroupedSnippetGroup ? "" : normalizedGroup;
}

function snippetMatchesQuery(snippet: CommandSnippet, normalizedQuery: string) {
  if (!normalizedQuery) {
    return true;
  }
  return [
    snippet.title,
    snippet.command,
    snippet.description || "",
    normalizeSnippetGroupName(snippet.group),
    ...snippet.tags,
  ].some((value) => value.toLowerCase().includes(normalizedQuery));
}

function historyMatchesQuery(entry: CommandHistoryEntry, normalizedQuery: string) {
  if (!normalizedQuery) {
    return true;
  }
  return entry.command.toLowerCase().includes(normalizedQuery);
}

function historySourceLabel(source: CommandHistoryEntry["source"]) {
  return source === "terminal_input" ? t("终端", "Terminal") : t("发送", "Send");
}

function firstCommandLine(command: string) {
  return command.split(/\r?\n/u)[0] || command;
}
