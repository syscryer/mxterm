import type { RemoteFileEditorTab } from "../editor/remoteFileEditorTypes";
import { normalizeRemotePath, remotePathAncestors, remotePathParent } from "./remoteFilePaths.ts";
import type { RemoteFileEntry } from "./remoteFileTypes";

export interface RemoteFileDeleteTarget {
  connectionId: string;
  entries: RemoteFileEntry[];
  includesTab: (tab: Pick<RemoteFileEditorTab, "connectionId" | "path">) => boolean;
}

export function createRemoteFileDeleteTarget(
  connectionId: string,
  selection: RemoteFileEntry[],
): RemoteFileDeleteTarget {
  const byPath = new Map<string, RemoteFileEntry>();
  for (const entry of selection) {
    const path = normalizeRemotePath(entry.path);
    byPath.set(path, { ...entry, path });
  }

  // Check only exact ancestor paths, even when thousands of siblings are selected.
  const entries = [...byPath.values()].filter((entry) =>
    !remotePathAncestors(entry.path).some((parent) => byPath.get(parent)?.type === "directory"),
  ).sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path));
  const paths = new Set(entries.map((entry) => entry.path));
  return {
    connectionId,
    entries,
    includesTab(tab) {
      return tab.connectionId === connectionId && (
        paths.has(tab.path) || remotePathAncestors(tab.path).some((parent) => paths.has(parent))
      );
    },
  };
}

export function remoteFileTabId(connectionId: string, path: string) {
  return `file:${connectionId}:${normalizeRemotePath(path)}`;
}

export function createRemoteFileTabRename(connectionId: string, oldPath: string, newPath: string) {
  const previous = normalizeRemotePath(oldPath);
  const next = normalizeRemotePath(newPath);
  const previousId = remoteFileTabId(connectionId, previous);
  const nextId = remoteFileTabId(connectionId, next);

  function id(value: string): string;
  function id(value: string | null): string | null;
  function id(value: string | null) {
    return value === previousId || value?.startsWith(previousId + "/")
      ? nextId + value.slice(previousId.length)
      : value;
  }

  function tab(item: RemoteFileEditorTab) {
    const nextTabId = id(item.id);
    if (nextTabId === item.id) return item;
    const path = next + item.path.slice(previous.length);
    return { ...item, id: nextTabId, path, name: remoteFileName(path) };
  }

  return { id, tab };
}

export function uniqueRemoteParentPaths(entries: RemoteFileEntry[]) {
  return Array.from(new Set(entries.map((entry) => remotePathParent(entry.path))));
}

export function remoteFileDeleteDescription(entries: RemoteFileEntry[], affectedTabs: number, dirtyTabs: number) {
  const base =
    entries.length === 1
      ? `确认删除“${entries[0].path}”吗？这个操作无法撤销。`
      : `确认删除选中的 ${entries.length.toString()} 个远程条目吗？这个操作无法撤销。`;
  if (dirtyTabs > 0) {
    return `${base} 将同时关闭 ${affectedTabs.toString()} 个已打开文件，其中 ${dirtyTabs.toString()} 个有未保存修改。`;
  }
  if (affectedTabs > 0) {
    return `${base} 将同时关闭 ${affectedTabs.toString()} 个已打开文件。`;
  }
  return base;
}

export function joinRemotePath(parentPath: string, name: string) {
  const normalizedParent = normalizeRemotePath(parentPath);
  const cleanName = name.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!cleanName) {
    return normalizedParent;
  }
  return normalizeRemotePath(
    normalizedParent === "/" ? `/${cleanName}` : `${normalizedParent}/${cleanName}`,
  );
}

export function remoteFileName(path: string) {
  const normalizedPath = normalizeRemotePath(path);
  if (normalizedPath === "/") {
    return "/";
  }
  const parts = normalizedPath.split("/").filter(Boolean);
  return parts[parts.length - 1] || normalizedPath;
}

export function isClosableSavedRemoteFileTab(tab: RemoteFileEditorTab) {
  return !tab.dirty && (tab.saveState === "ready" || tab.saveState === "saved");
}

export function isValidRemoteBaseName(name: string) {
  const trimmed = name.trim();
  return Boolean(trimmed) && trimmed !== "." && trimmed !== ".." && !/[\\/]/.test(trimmed);
}

export function remoteFileNameValidationMessage(name: string) {
  const trimmed = name.trim();
  if (!trimmed) {
    return "请输入名称。";
  }
  if (trimmed === "." || trimmed === "..") {
    return "名称不能是 . 或 ..。";
  }
  if (/[\\/]/.test(trimmed)) {
    return "这里只能填写名称，不能包含路径。";
  }
  return "请输入有效名称。";
}
