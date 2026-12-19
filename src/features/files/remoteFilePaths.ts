import type { RemoteFileEntry } from "./remoteFileTypes";

export function normalizeRemotePath(path: string | null | undefined) {
  const normalized = (path || "/").trim().replace(/\\/g, "/").replace(/\/+/g, "/");
  if (!normalized) {
    return "/";
  }
  if (normalized === "/") {
    return "/";
  }
  return normalized.replace(/\/$/, "");
}

const baseNameCollator = new Intl.Collator(undefined, { sensitivity: "base" });
const nameCollator = new Intl.Collator();

export function sortRemoteFileEntries(entries: RemoteFileEntry[]) {
  return [...entries].sort((left, right) =>
    remoteFileRank(left.type) - remoteFileRank(right.type) ||
    baseNameCollator.compare(left.name, right.name) ||
    nameCollator.compare(left.name, right.name),
  );
}

export function visibleEntries(entries: RemoteFileEntry[], showHidden: boolean) {
  return showHidden ? entries : entries.filter((entry) => !entry.name.startsWith("."));
}

export function remoteFileRank(kind: RemoteFileEntry["type"]) {
  if (kind === "directory") {
    return 0;
  }
  if (kind === "symlink") {
    return 1;
  }
  if (kind === "file") {
    return 2;
  }
  return 3;
}

export function remotePathParent(path: string | null | undefined) {
  const normalizedPath = normalizeRemotePath(path);
  if (normalizedPath === "/") {
    return "/";
  }

  const parentPath = normalizedPath.slice(0, normalizedPath.lastIndexOf("/"));
  return parentPath || "/";
}

export function remotePathAncestors(path: string | null | undefined) {
  const normalizedPath = normalizeRemotePath(path);
  if (normalizedPath === "/") {
    return [];
  }

  const segments = normalizedPath.split("/").filter(Boolean);
  return segments.map((_, index) => (
    index === 0 ? "/" : `/${segments.slice(0, index).join("/")}`
  ));
}

export function isRemotePathStrictDescendant(path: string | null | undefined, ancestor: string | null | undefined) {
  const normalizedPath = normalizeRemotePath(path);
  const normalizedAncestor = normalizeRemotePath(ancestor);
  if (normalizedPath === normalizedAncestor) {
    return false;
  }
  if (normalizedAncestor === "/") {
    return normalizedPath !== "/";
  }
  return normalizedPath.startsWith(`${normalizedAncestor}/`);
}

export function shouldShowRemoteDirectoryEmptyRow({
  childCount,
  loaded,
  loading,
}: {
  childCount: number;
  loaded: boolean;
  loading: boolean;
}) {
  return loaded && !loading && childCount === 0;
}

export interface RemoteFileTreeRow {
  depth: number;
  entry: RemoteFileEntry;
  empty?: boolean;
}

// The index covers the entire expanded tree, including rows outside the DOM.
// Empty-folder hints consume a row but are never selection or reveal targets.
export function buildRemoteFileTree(
  entries: RemoteFileEntry[],
  directoryEntries: Record<string, RemoteFileEntry[]>,
  expanded: Record<string, boolean>,
  showHidden: boolean,
  loadingPath: string | null,
) {
  const rows: RemoteFileTreeRow[] = [];
  const indexByPath = new Map<string, number>();
  function append(children: RemoteFileEntry[], depth: number) {
    for (const entry of children) {
      indexByPath.set(normalizeRemotePath(entry.path), rows.length);
      rows.push({ depth, entry });
      if (entry.type !== "directory" || !expanded[entry.path]) continue;
      const listing = directoryEntries[entry.path];
      if (!listing) continue;
      const visible = visibleEntries(listing, showHidden);
      if (shouldShowRemoteDirectoryEmptyRow({
        childCount: visible.length,
        loaded: true,
        loading: loadingPath === entry.path,
      })) {
        rows.push({ depth, entry, empty: true });
      } else if (visible.length) {
        append(visible, depth + 1);
      }
    }
  }
  append(entries, 0);
  return { rows, indexByPath };
}

export function selectedEntriesInVisibleOrder(
  selectedEntriesByPath: Record<string, RemoteFileEntry>,
  indexByPath: Map<string, number>,
) {
  return Object.keys(selectedEntriesByPath).sort((a, b) => {
    const left = indexByPath.get(a);
    const right = indexByPath.get(b);
    if (left === undefined && right === undefined) return a < b ? -1 : a > b ? 1 : 0;
    return (left ?? Infinity) - (right ?? Infinity);
  }).map((path) => selectedEntriesByPath[path]);
}
