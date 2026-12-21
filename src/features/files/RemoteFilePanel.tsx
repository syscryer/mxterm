import { t } from "../../shared/i18n/language";
import { useLanguage } from "../../shared/i18n/useLanguage";
import {
  ArrowUp,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  Clipboard,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  FilePlus,
  FileText,
  FolderPlus,
  Info,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import {
  memo,
  startTransition,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
} from "react";

import type { ConnectionProfile } from "../connections/connectionTypes";
import { remoteFileList, remoteFileMetadata } from "../../shared/tauri/commands";
import { hasTauriRuntime } from "../../shared/tauri/runtime";
import { calculateVirtualWindow } from "../../shared/ui/virtualWindow";
import { useVirtualViewport } from "../../shared/ui/useVirtualViewport";
import { Tooltip } from "../../shared/ui/Tooltip";
import { ToolPanelTabs, defaultToolPanelTools, type ToolPanelTool } from "../../shared/ui/ToolPanelTabs";
import { RemoteFileIcon } from "./RemoteFileIcon";
import { RemoteFileInfoTooltip, type RemoteFileInfoState } from "./RemoteFileInfoTooltip";
import {
  isRemotePathStrictDescendant,
  normalizeRemotePath,
  remotePathAncestors,
  remotePathParent,
  buildRemoteFileTree,
  selectedEntriesInVisibleOrder,
  sortRemoteFileEntries,
  visibleEntries,
} from "./remoteFilePaths";
import type { RemoteFileEntry, RemoteFileEntryMetadata } from "./remoteFileTypes";

export type RemoteFileTool = ToolPanelTool;

export interface RemoteFileUploadItem {
  file: File;
  relativePath: string;
}

interface RemoteFilePanelProps {
  active: boolean;
  activeTool: RemoteFileTool;
  availableTools?: RemoteFileTool[];
  connection: ConnectionProfile | null;
  locateRequest?: RemoteFileLocateRequest | null;
  refreshRequest?: RemoteFileRefreshRequest | null;
  resolveTerminalPath?: () => string | null;
  transferPanel?: ReactNode;
  nativeDropTargetPath?: string | null;
  monitorPanel?: ReactNode;
  aiPanel?: ReactNode;
  commandPanel?: ReactNode;
  onCopyPath?: (path: string) => void;
  onCreateDirectory?: (parentPath: string) => void;
  onCreateFile?: (parentPath: string) => void;
  onDeleteEntries?: (entries: RemoteFileEntry[]) => void;
  onDeleteEntry?: (entry: RemoteFileEntry) => void;
  onDownloadEntries?: (entries: RemoteFileEntry[]) => void;
  onDownloadEntry?: (entry: RemoteFileEntry) => void;
  onOpenFile?: (entry: RemoteFileEntry) => void;
  onRenameEntry?: (entry: RemoteFileEntry) => void;
  onShowProperties?: (entry: RemoteFileEntry) => void;
  onToolChange?: (tool: RemoteFileTool) => void;
  onToggleRightPane?: () => void;
  onUploadDirectory?: (parentPath: string) => void;
  onUploadFile?: (parentPath: string) => void;
  onUploadItems?: (parentPath: string, items: RemoteFileUploadItem[]) => void;
  stateKey?: string;
  terminalPath?: string | null;
  toolsPanel?: ReactNode;
}

interface RemoteFileRefreshRequest {
  connectionId: string;
  id: number;
  path: string;
}

interface RemoteFileLocateRequest {
  connectionId: string;
  id: number;
  path: string;
}

interface FileSystemEntryLike {
  isDirectory: boolean;
  isFile: boolean;
  name: string;
}

interface FileSystemFileEntryLike extends FileSystemEntryLike {
  file: (success: (file: File) => void, error?: (error: DOMException) => void) => void;
}

interface FileSystemDirectoryReaderLike {
  readEntries: (
    success: (entries: FileSystemEntryLike[]) => void,
    error?: (error: DOMException) => void,
  ) => void;
}

interface FileSystemDirectoryEntryLike extends FileSystemEntryLike {
  createReader: () => FileSystemDirectoryReaderLike;
}

interface DataTransferItemWithEntry {
  webkitGetAsEntry?: () => FileSystemEntryLike | null;
}

const fileRowHeight = 26;

interface RemoteFileInfoTarget {
  cacheKey: string;
  entry: RemoteFileEntry;
}

interface RemoteFileInfoCandidate extends RemoteFileInfoTarget {
  anchor: HTMLButtonElement;
  connectionId: string;
}

const previewDirectoryEntries: Record<string, RemoteFileEntry[]> = {
  "/": [
    { name: "logs", path: "/opt/app/logs", type: "directory" },
    { name: "config", path: "/opt/app/config", type: "directory" },
    { name: "app.log", path: "/opt/app/app.log", type: "file" },
    { name: "nginx.conf", path: "/opt/app/nginx.conf", type: "file" },
  ],
  "/opt/app/config": [
    { name: "app.conf", path: "/opt/app/config/app.conf", type: "file" },
    { name: "sites-enabled", path: "/opt/app/config/sites-enabled", type: "directory" },
  ],
  "/opt/app/config/sites-enabled": [
    { name: "default.conf", path: "/opt/app/config/sites-enabled/default.conf", type: "file" },
  ],
  "/opt/app/logs": [
    { name: "app.log", path: "/opt/app/logs/app.log", type: "file" },
    { name: "deploy.log", path: "/opt/app/logs/deploy.log", type: "file" },
  ],
};

const defaultRemotePath = "/";
const loadingIndicatorDelayMs = 180;
const remoteFileInfoDelayMs = 2000;
const remoteFileInfoTooltipId = "remote-file-info-tooltip";


interface RemoteFilePanelStateSnapshot {
  activeDirectoryPath: string;
  currentPath: string;
  directoryEntries: Record<string, RemoteFileEntry[]>;
  expandedDirectories: Record<string, boolean>;
  locatedDirectoryPath: string | null;
  showHidden: boolean;
}

const remoteFilePanelStateCache = new Map<string, RemoteFilePanelStateSnapshot>();

function RemoteFilePanelComponent({
  active = true,
  activeTool,
  availableTools,
  connection,
  locateRequest,
  refreshRequest,
  resolveTerminalPath,
  transferPanel,
  nativeDropTargetPath = null,
  monitorPanel,
  aiPanel,
  commandPanel,
  onCopyPath,
  onCreateDirectory,
  onCreateFile,
  onDeleteEntries,
  onDeleteEntry,
  onDownloadEntries,
  onDownloadEntry,
  onOpenFile,
  onRenameEntry,
  onShowProperties,
  onToolChange,
  onToggleRightPane,
  onUploadDirectory,
  onUploadFile,
  onUploadItems,
  stateKey,
  terminalPath,
  toolsPanel,
}: RemoteFilePanelProps) {
  useLanguage();
  const connectionId = connection?.id || null;
  const terminalDirectory = terminalPath ? normalizeRemotePath(terminalPath) : null;
  const initialStateRef = useRef<RemoteFilePanelStateSnapshot | null>(
    stateKey ? remoteFilePanelStateCache.get(stateKey) || null : null,
  );
  const initialState = initialStateRef.current;
  const [currentPath, setCurrentPath] = useState(defaultRemotePath);
  const [activeDirectoryPath, setActiveDirectoryPath] = useState(
    initialState?.activeDirectoryPath || defaultRemotePath,
  );
  const [directoryEntries, setDirectoryEntries] = useState<Record<string, RemoteFileEntry[]>>(
    initialState?.directoryEntries || {},
  );
  const [expandedDirectories, setExpandedDirectories] = useState<Record<string, boolean>>(
    initialState?.expandedDirectories || {},
  );
  const [locatedDirectoryPath, setLocatedDirectoryPath] = useState<string | null>(
    initialState?.locatedDirectoryPath || null,
  );
  const [showHidden, setShowHidden] = useState(initialState?.showHidden || false);
  const [uploadMenuOpen, setUploadMenuOpen] = useState(false);
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const [loadingPath, setLoadingPath] = useState<string | null>(null);
  const [visibleLoadingPath, setVisibleLoadingPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingRevealScrollPath, setPendingRevealScrollPath] = useState<string | null>(null);
  const [selectedEntriesByPath, setSelectedEntriesByPath] = useState<Record<string, RemoteFileEntry>>({});
  const [selectionAnchorPath, setSelectionAnchorPath] = useState<string | null>(null);
  const [remoteFileInfoTarget, setRemoteFileInfoTarget] = useState<RemoteFileInfoTarget | null>(null);
  const [remoteFileInfoState, setRemoteFileInfoState] = useState<RemoteFileInfoState | null>(null);
  const loadingIndicatorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const remoteFileInfoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const remoteFileInfoAnchorRef = useRef<HTMLElement | null>(null);
  const remoteFileInfoCandidateRef = useRef<RemoteFileInfoCandidate | null>(null);
  const remoteFileInfoVisibleKeyRef = useRef<string | null>(null);
  const remoteFileMetadataCacheRef = useRef(new Map<string, RemoteFileInfoState>());
  const remoteFileMetadataRequestRef = useRef(new Map<string, Promise<RemoteFileEntryMetadata>>());
  const remoteFileMetadataGenerationRef = useRef(new Map<string, number>());
  const fileListRef = useRef<HTMLDivElement | null>(null);
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const [menuPath, setMenuPath] = useState<string | null>(null);
  const [dragPath, setDragPath] = useState<string | null>(null);
  const remoteFileRowRefs = useRef(new Map<string, HTMLButtonElement>());
  const connectionLoadScopeRef = useRef(0);
  const directoryLoadRequestRef = useRef(0);
  const directoryEntriesRef = useRef<Record<string, RemoteFileEntry[]>>(initialState?.directoryEntries || {});
  const lastConnectionIdRef = useRef(connectionId);
  const mountedRef = useRef(true);
  const visibleTools = availableTools?.length ? availableTools : defaultToolPanelTools;
  const effectiveActiveTool = visibleTools.includes(activeTool) ? activeTool : visibleTools[0] || "commands";
  const filePanelRenderKey = `${stateKey || connectionId || "preview"}:${effectiveActiveTool}:${currentPath}`;
  const [readyFilePanelRenderKey, setReadyFilePanelRenderKey] = useState("");
  const fileTreeReady = active && readyFilePanelRenderKey === filePanelRenderKey;

  const entries = useMemo(
    () => (fileTreeReady ? visibleEntries(directoryEntries[currentPath] || [], showHidden) : []),
    [currentPath, directoryEntries, fileTreeReady, showHidden],
  );
  const hasExpandedDirectories = useMemo(
    () => fileTreeReady && Object.values(expandedDirectories).some(Boolean),
    [expandedDirectories, fileTreeReady],
  );
  const { rows: visibleRows, indexByPath } = useMemo(
    () => buildRemoteFileTree(entries, directoryEntries, expandedDirectories, showHidden, visibleLoadingPath),
    [directoryEntries, entries, expandedDirectories, showHidden, visibleLoadingPath],
  );
  const viewport = useVirtualViewport(fileListRef, fileRowHeight, visibleRows.length);
  const rowWindow = calculateVirtualWindow({
    ...viewport,
    itemCount: visibleRows.length,
    rowHeight: fileRowHeight,
    overscan: 8,
  });
  const selectedEntries = useMemo(
    () => fileTreeReady ? selectedEntriesInVisibleOrder(selectedEntriesByPath, indexByPath) : [],
    [fileTreeReady, selectedEntriesByPath, indexByPath],
  );

  useEffect(() => {
    const nextConnectionId = connectionId;
    if (lastConnectionIdRef.current === nextConnectionId) {
      return;
    }
    lastConnectionIdRef.current = nextConnectionId;
    connectionLoadScopeRef.current += 1;
    directoryLoadRequestRef.current += 1;
    directoryEntriesRef.current = {};
    setDirectoryEntries({});
    setExpandedDirectories({});
    setLocatedDirectoryPath(null);
    setUploadMenuOpen(false);
    setDropTargetPath(null);
    clearSelection();
    setCurrentPath(defaultRemotePath);
    setActiveDirectoryPath(defaultRemotePath);
    setLoadingPath(null);
    setVisibleLoadingPath(null);
    setPendingRevealScrollPath(null);
    setError(null);
    clearLoadingIndicatorTimer();
    closeRemoteFileInfo();
    remoteFileMetadataCacheRef.current.clear();
    remoteFileMetadataRequestRef.current.clear();
    remoteFileMetadataGenerationRef.current.clear();
  }, [connectionId]);

  useLayoutEffect(() => {
    if (!stateKey) {
      return;
    }
    remoteFilePanelStateCache.set(stateKey, {
      activeDirectoryPath,
      currentPath,
      directoryEntries,
      expandedDirectories,
      locatedDirectoryPath,
      showHidden,
    });
  }, [
    activeDirectoryPath,
    currentPath,
    directoryEntries,
    expandedDirectories,
    locatedDirectoryPath,
    showHidden,
    stateKey,
  ]);

  useLayoutEffect(() => {
    if (active && effectiveActiveTool === "files" && connectionId) {
      return;
    }
    setReadyFilePanelRenderKey("");
    setFocusedPath(null);
    setMenuPath(null);
    setDragPath(null);
    closeRemoteFileInfo();
  }, [active, connectionId, effectiveActiveTool]);

  useEffect(() => {
    if (!active || effectiveActiveTool !== "files" || !connectionId) {
      return;
    }
    const frameId = requestAnimationFrame(() => {
      if (mountedRef.current) {
        startTransition(() => {
          setReadyFilePanelRenderKey(filePanelRenderKey);
        });
      }
    });
    return () => cancelAnimationFrame(frameId);
  }, [active, connectionId, effectiveActiveTool, filePanelRenderKey]);

  useLayoutEffect(() => {
    if (!fileTreeReady || !pendingRevealScrollPath) {
      return;
    }

    const targetPath = pendingRevealScrollPath;
    if (targetPath === defaultRemotePath) {
      fileListRef.current?.scrollTo({ top: 0, left: 0, behavior: "smooth" });
      setPendingRevealScrollPath(null);
      return;
    }

    const targetRow = remoteFileRowRefs.current.get(targetPath);
    if (!targetRow) {
      const index = indexByPath.get(targetPath);
      const list = fileListRef.current;
      if (index !== undefined && list) {
        // Mount a distant target before asking the browser for precise alignment.
        list.scrollTop = (index + 0.5) * fileRowHeight - list.clientHeight / 2;
      }
      return;
    }

    const frameId = requestAnimationFrame(() => {
      targetRow.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
      setPendingRevealScrollPath(null);
    });
    return () => cancelAnimationFrame(frameId);
  }, [fileTreeReady, pendingRevealScrollPath, indexByPath, rowWindow.startIndex, rowWindow.endIndexExclusive]);

  useEffect(() => {
    // 隐藏的常驻面板不发起远程请求；切回后复用已缓存的路径和展开状态。
    if (!active) {
      return;
    }
    void loadDirectory(currentPath);
  }, [active, connectionId, currentPath]);

  useEffect(() => {
    if (!active) {
      return;
    }
    if (!refreshRequest || !connection || refreshRequest.connectionId !== connection.id) {
      return;
    }
    void loadDirectory(refreshRequest.path, true);
  }, [active, connectionId, refreshRequest?.connectionId, refreshRequest?.id, refreshRequest?.path]);

  useEffect(() => {
    if (!active || effectiveActiveTool !== "files") {
      return;
    }
    if (!locateRequest || !connection || locateRequest.connectionId !== connection.id) {
      return;
    }

    const path = normalizeRemotePath(locateRequest.path);
    navigateToPath(path);
  }, [active, connectionId, effectiveActiveTool, locateRequest?.connectionId, locateRequest?.id, locateRequest?.path]);

  useEffect(
    () => () => {
      mountedRef.current = false;
      connectionLoadScopeRef.current += 1;
      directoryLoadRequestRef.current += 1;
      clearLoadingIndicatorTimer();
      clearRemoteFileInfoTimer();
    },
    [],
  );

  const isCurrentPathLoading = loadingPath === currentPath;
  const showCurrentPathLoading = visibleLoadingPath === currentPath;
  const disabled = !connection;
  const effectiveDropTargetPath = dropTargetPath || nativeDropTargetPath;

  if (!active) {
    return (
      <aside
        className="tool-pane is-hidden"
        aria-label={t("右侧工具面板", "Right tool panel")}
        aria-hidden="true"
        data-remote-file-panel-placeholder="true"
      />
    );
  }

  return (
    <aside className={`tool-pane ${active ? "" : "is-hidden"}`} aria-label={t("右侧工具面板", "Right tool panel")} aria-hidden={!active}>
      <ToolPanelTabs
        activeTool={effectiveActiveTool}
        availableTools={visibleTools}
        onToolChange={onToolChange}
        onToggleRightPane={onToggleRightPane}
      />
      <div className="tool-panel-slot" hidden={effectiveActiveTool !== "tools"}>
        {toolsPanel || <p className="file-panel-empty">{t("打开一个 SSH 会话后显示工具。", "Open an SSH session to see tools.")}</p>}
      </div>
      <div className="tool-panel-slot" hidden={effectiveActiveTool !== "ai"}>
        {aiPanel || <p className="file-panel-empty">{t("正在加载 AI 面板...", "Loading AI panel…")}</p>}
      </div>
      {effectiveActiveTool === "monitor" ? (
        <div className="monitor-tool-body">
          {monitorPanel || <p className="file-panel-empty">{t("打开一个 SSH 会话后显示监控。", "Open an SSH session to view monitoring.")}</p>}
        </div>
      ) : effectiveActiveTool === "commands" ? (
        commandPanel || <p className="file-panel-empty">{t("还没有命令片段。", "No snippets yet.")}</p>
      ) : effectiveActiveTool === "files" ? (
        <>
          <FilePanelShell
            disabled={disabled}
            hasExpandedDirectories={hasExpandedDirectories}
            loading={Boolean(visibleLoadingPath)}
            path={activeDirectoryPath}
            showHidden={showHidden}
            terminalPath={terminalDirectory}
            locatedDirectoryPath={locatedDirectoryPath}
            canLocateTerminalDirectory={Boolean(terminalDirectory || resolveTerminalPath)}
            uploadMenuOpen={uploadMenuOpen}
            onLocateTerminalDirectory={revealTerminalDirectory}
            onPathSubmit={navigateToPath}
            onRefresh={() => void loadDirectory(activeDirectoryPath, true)}
            onCollapseExpandedDirectories={collapseExpandedDirectories}
            onToggleHidden={() => setShowHidden((value) => !value)}
            onToggleUploadMenu={() => setUploadMenuOpen((open) => !open)}
            onCreateDirectory={connection ? onCreateDirectory : undefined}
            onCreateFile={connection ? onCreateFile : undefined}
            onCopyCurrentPath={connection ? () => onCopyPath?.(activeDirectoryPath) : undefined}
            onUploadDirectory={connection ? onUploadDirectory : undefined}
            onUploadFile={connection ? onUploadFile : undefined}
          >
            {!connection ? (
              <p className="file-panel-empty">{t("打开一个 SSH 会话后显示远程文件。", "Open an SSH session to browse remote files.")}</p>
            ) : (
              <>
                {error ? <p className="file-panel-error">{error}</p> : null}
                {!fileTreeReady ? (
                  <div
                    className={`file-list ${effectiveDropTargetPath === activeDirectoryPath ? "is-drop-target" : ""}`}
                    data-remote-file-drop-target={activeDirectoryPath}
                  >
                    <section className="remote-file-tree" aria-label={t("远程文件树", "Remote file tree")}>
                      <p className="file-panel-empty">{t("正在恢复文件视图...", "Restoring file view…")}</p>
                    </section>
                  </div>
                ) : (
                  <ContextMenu.Root>
                    <ContextMenu.Trigger asChild>
                      <div
                        ref={fileListRef}
                        onScroll={() => {
                          if (remoteFileInfoCandidateRef.current) closeRemoteFileInfo();
                        }}
                        className={`file-list ${effectiveDropTargetPath === activeDirectoryPath ? "is-drop-target" : ""}`}
                        data-remote-file-drop-target={activeDirectoryPath}
                        onDragEnter={(event) => handleLocalDragEnter(event, activeDirectoryPath)}
                        onDragLeave={(event) => handleLocalDragLeave(event, activeDirectoryPath)}
                        onDragOver={(event) => handleLocalDragOver(event, activeDirectoryPath)}
                        onDrop={(event) => handleDropUpload(event, activeDirectoryPath)}
                      >
                        <section className="remote-file-tree" aria-label={t("远程文件树", "Remote file tree")}>
                          {entries.length ? (
                            renderRows()
                          ) : showCurrentPathLoading ? (
                            <p className="file-panel-empty">{t("读取目录中...", "Reading directory…")}</p>
                          ) : isCurrentPathLoading ? null : (
                            <p className="file-panel-empty">{t("当前目录为空。", "This folder is empty.")}</p>
                          )}
                        </section>
                      </div>
                    </ContextMenu.Trigger>
                    <ContextMenu.Portal>
                      <ContextMenu.Content className="context-menu-content">
                        {renderBlankMenu()}
                      </ContextMenu.Content>
                    </ContextMenu.Portal>
                  </ContextMenu.Root>
                )}
              </>
            )}
            {transferPanel ? <div className="file-transfer-dock-wrap">{transferPanel}</div> : null}
          </FilePanelShell>
          <RemoteFileInfoTooltip
            anchorRef={remoteFileInfoAnchorRef}
            entry={remoteFileInfoTarget?.entry || null}
            id={remoteFileInfoTooltipId}
            open={Boolean(remoteFileInfoTarget)}
            state={remoteFileInfoState}
            onOpenChange={(open) => {
              if (!open) {
                closeRemoteFileInfo();
              }
            }}
          />
        </>
      ) : null}
    </aside>
  );

  function currentDirectoryEntry(): RemoteFileEntry {
    return {
      name: remotePathName(activeDirectoryPath),
      path: activeDirectoryPath,
      type: "directory",
    };
  }

  function clearRemoteFileInfoTimer() {
    if (remoteFileInfoTimerRef.current) {
      clearTimeout(remoteFileInfoTimerRef.current);
      remoteFileInfoTimerRef.current = null;
    }
  }

  function closeRemoteFileInfo() {
    clearRemoteFileInfoTimer();
    remoteFileInfoCandidateRef.current = null;
    remoteFileInfoVisibleKeyRef.current = null;
    remoteFileInfoAnchorRef.current = null;
    setRemoteFileInfoTarget(null);
    setRemoteFileInfoState(null);
  }

  function scheduleRemoteFileInfo(entry: RemoteFileEntry, anchor: HTMLButtonElement) {
    if (!connection) {
      return;
    }
    clearRemoteFileInfoTimer();
    const normalizedEntry = { ...entry, path: normalizeRemotePath(entry.path) };
    const candidate: RemoteFileInfoCandidate = {
      anchor,
      cacheKey: remoteFileInfoCacheKey(connection.id, normalizedEntry.path),
      connectionId: connection.id,
      entry: normalizedEntry,
    };
    remoteFileInfoCandidateRef.current = candidate;
    remoteFileInfoTimerRef.current = setTimeout(() => {
      remoteFileInfoTimerRef.current = null;
      if (remoteFileInfoCandidateRef.current !== candidate || connectionId !== candidate.connectionId) {
        return;
      }
      remoteFileInfoAnchorRef.current = candidate.anchor;
      remoteFileInfoVisibleKeyRef.current = candidate.cacheKey;
      setRemoteFileInfoTarget({ cacheKey: candidate.cacheKey, entry: candidate.entry });
      const cached = remoteFileMetadataCacheRef.current.get(candidate.cacheKey);
      setRemoteFileInfoState(cached || { status: "loading" });
      if (!cached) {
        beginRemoteFileInfoLoad(candidate);
      }
    }, remoteFileInfoDelayMs);
  }

  function beginRemoteFileInfoLoad(candidate: RemoteFileInfoCandidate) {
    if (remoteFileMetadataRequestRef.current.has(candidate.cacheKey)) {
      return;
    }
    const requestScope = connectionLoadScopeRef.current;
    const requestGeneration = remoteFileMetadataGenerationRef.current.get(candidate.cacheKey) || 0;
    const request = hasTauriRuntime()
      ? remoteFileMetadata(candidate.connectionId, candidate.entry.path)
      : Promise.resolve(previewRemoteFileInfoMetadata(candidate.entry));
    remoteFileMetadataRequestRef.current.set(candidate.cacheKey, request);
    void request
      .then((metadata) => {
        if (
          connectionLoadScopeRef.current !== requestScope ||
          (remoteFileMetadataGenerationRef.current.get(candidate.cacheKey) || 0) !== requestGeneration
        ) {
          return;
        }
        const nextState: RemoteFileInfoState = { metadata, status: "ready" };
        remoteFileMetadataCacheRef.current.set(candidate.cacheKey, nextState);
        if (remoteFileInfoVisibleKeyRef.current === candidate.cacheKey) {
          setRemoteFileInfoState(nextState);
        }
      })
      .catch(() => {
        if (
          connectionLoadScopeRef.current !== requestScope ||
          (remoteFileMetadataGenerationRef.current.get(candidate.cacheKey) || 0) !== requestGeneration
        ) {
          return;
        }
        const nextState: RemoteFileInfoState = {
          error: t("属性读取失败，请刷新后重试。", "Could not read properties. Refresh to retry."),
          status: "error",
        };
        remoteFileMetadataCacheRef.current.set(candidate.cacheKey, nextState);
        if (remoteFileInfoVisibleKeyRef.current === candidate.cacheKey) {
          setRemoteFileInfoState(nextState);
        }
      })
      .finally(() => {
        if (remoteFileMetadataRequestRef.current.get(candidate.cacheKey) === request) {
          remoteFileMetadataRequestRef.current.delete(candidate.cacheKey);
        }
      });
  }

  function invalidateRemoteFileMetadataCache(path: string) {
    if (!connectionId) {
      return;
    }
    const normalizedPath = normalizeRemotePath(path);
    const cachePrefix = `${connectionId}\0`;
    const affectedKeys = new Set([
      ...remoteFileMetadataCacheRef.current.keys(),
      ...remoteFileMetadataRequestRef.current.keys(),
    ]);
    for (const cacheKey of affectedKeys) {
      if (!cacheKey.startsWith(cachePrefix)) {
        continue;
      }
      const cachedPath = cacheKey.slice(cachePrefix.length);
      if (cachedPath === normalizedPath || isRemotePathStrictDescendant(cachedPath, normalizedPath)) {
        remoteFileMetadataGenerationRef.current.set(
          cacheKey,
          (remoteFileMetadataGenerationRef.current.get(cacheKey) || 0) + 1,
        );
        remoteFileMetadataCacheRef.current.delete(cacheKey);
        remoteFileMetadataRequestRef.current.delete(cacheKey);
      }
    }
    const pendingPath = remoteFileInfoCandidateRef.current?.entry.path;
    const visiblePath = remoteFileInfoTarget?.entry.path;
    if ([pendingPath, visiblePath].some(
      (targetPath) => targetPath === normalizedPath || isRemotePathStrictDescendant(targetPath, normalizedPath),
    )) {
      closeRemoteFileInfo();
    }
  }

  function navigateToPath(path: string) {
    const normalizedPath = normalizeRemotePath(path);
    revealDirectoryPath(normalizedPath, false);
  }

  function revealTerminalDirectory() {
    const resolvedTerminalDirectory = resolveTerminalPath?.() || terminalDirectory;
    if (!resolvedTerminalDirectory) {
      return;
    }

    revealDirectoryPath(resolvedTerminalDirectory, true);
  }

  function revealDirectoryPath(path: string, markLocated: boolean) {
    const normalizedPath = normalizeRemotePath(path);
    const ancestorPaths = remotePathAncestors(normalizedPath);
    const expandablePaths = [...ancestorPaths, normalizedPath].filter(
      (path) => path !== defaultRemotePath && isRemotePathStrictDescendant(path, defaultRemotePath),
    );

    setCurrentPath(defaultRemotePath);
    setActiveDirectoryPath(normalizedPath);
    setLocatedDirectoryPath(markLocated ? normalizedPath : null);
    setPendingRevealScrollPath(normalizedPath);
    clearSelection();
    setUploadMenuOpen(false);
    setExpandedDirectories((current) => {
      const next = { ...current };
      for (const path of expandablePaths) {
        next[path] = true;
      }
      return next;
    });

    void loadRevealPath([defaultRemotePath, ...expandablePaths]);
  }

  function collapseExpandedDirectories() {
    if (hasExpandedDirectories) {
      setPendingRevealScrollPath(null);
      setExpandedDirectories({});
      setActiveDirectoryPath(currentPath);
    }
  }

  async function loadDirectory(path: string, force = false) {
    const normalizedPath = normalizeRemotePath(path);
    if (!connection) {
      return;
    }
    if (force) {
      invalidateRemoteFileMetadataCache(normalizedPath);
    }
    if (!force && directoryEntriesRef.current[normalizedPath]) {
      setError(null);
      return;
    }

    const requestLoadScope = connectionLoadScopeRef.current;
    const requestId = directoryLoadRequestRef.current + 1;
    directoryLoadRequestRef.current = requestId;
    clearLoadingIndicatorTimer();
    setLoadingPath(normalizedPath);
    setVisibleLoadingPath(null);
    setError(null);
    loadingIndicatorTimerRef.current = setTimeout(() => {
      if (!isLatestDirectoryLoadRequest(requestLoadScope, requestId)) {
        return;
      }
      setVisibleLoadingPath((current) => current ?? normalizedPath);
    }, loadingIndicatorDelayMs);

    try {
      const nextEntries = hasTauriRuntime()
        ? await remoteFileList(connection.id, normalizedPath)
        : previewEntriesForPath(normalizedPath);

      if (connectionLoadScopeRef.current !== requestLoadScope) {
        return;
      }

      const sortedEntries = sortRemoteFileEntries(nextEntries);
      setDirectoryEntries((current) => {
        const next = {
          ...current,
          [normalizedPath]: sortedEntries,
        };
        directoryEntriesRef.current = next;
        return next;
      });
      if (isLatestDirectoryLoadRequest(requestLoadScope, requestId)) {
        setError(null);
      }
    } catch (error) {
      if (!isLatestDirectoryLoadRequest(requestLoadScope, requestId)) {
        return;
      }
      setError(formatError(error));
    } finally {
      if (!isLatestDirectoryLoadRequest(requestLoadScope, requestId)) {
        return;
      }
      clearLoadingIndicatorTimer();
      setLoadingPath((path) => (path === normalizedPath ? null : path));
      setVisibleLoadingPath((path) => (path === normalizedPath ? null : path));
    }
  }

  function isLatestDirectoryLoadRequest(scope: number, requestId: number) {
    return mountedRef.current &&
      connectionLoadScopeRef.current === scope &&
      directoryLoadRequestRef.current === requestId;
  }

  async function loadRevealPath(paths: string[]) {
    for (const path of paths) {
      await loadDirectory(path);
    }
  }

  function toggleDirectory(entry: RemoteFileEntry) {
    setPendingRevealScrollPath(null);
    setActiveDirectoryPath(entry.path);
    setLocatedDirectoryPath(null);
    setExpandedDirectories((current) => ({
      ...current,
      [entry.path]: !current[entry.path],
    }));
    if (!expandedDirectories[entry.path]) {
      void loadDirectory(entry.path);
    }
  }

  function clearSelection() {
    setSelectedEntriesByPath({});
    setSelectionAnchorPath(null);
  }

  function selectSingleEntry(entry: RemoteFileEntry) {
    const path = normalizeRemotePath(entry.path);
    setSelectedEntriesByPath({ [path]: { ...entry, path } });
    setSelectionAnchorPath(path);
  }

  function toggleEntrySelection(entry: RemoteFileEntry) {
    const path = normalizeRemotePath(entry.path);
    setSelectedEntriesByPath((current) => {
      const next = { ...current };
      if (next[path]) {
        delete next[path];
      } else {
        next[path] = { ...entry, path };
      }
      return next;
    });
    setSelectionAnchorPath(path);
  }

  function selectEntryRange(entry: RemoteFileEntry, append: boolean) {
    const path = normalizeRemotePath(entry.path);
    const anchorPath = selectionAnchorPath || path;
    const anchorIndex = indexByPath.get(anchorPath);
    const targetIndex = indexByPath.get(path);
    if (anchorIndex === undefined || targetIndex === undefined) {
      selectSingleEntry(entry);
      return;
    }

    const start = Math.min(anchorIndex, targetIndex);
    const end = Math.max(anchorIndex, targetIndex);
    setSelectedEntriesByPath((current) => {
      const next = append ? { ...current } : {};
      for (let index = start; index <= end; index += 1) {
        const row = visibleRows[index];
        if (row.empty) continue;
        const rowPath = normalizeRemotePath(row.entry.path);
        next[rowPath] = { ...row.entry, path: rowPath };
      }
      return next;
    });
    setSelectionAnchorPath(path);
  }

  function handleEntryClick(
    event: MouseEvent<HTMLButtonElement>,
    entry: RemoteFileEntry,
    isDirectory: boolean,
  ) {
    if (event.shiftKey) {
      event.preventDefault();
      selectEntryRange(entry, event.ctrlKey || event.metaKey);
      return;
    }

    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      toggleEntrySelection(entry);
      return;
    }

    if (isDirectory) {
      toggleDirectory(entry);
      return;
    }

    selectSingleEntry(entry);
  }

  function handleEntryContextMenu(entry: RemoteFileEntry) {
    const path = normalizeRemotePath(entry.path);
    if (!selectedEntriesByPath[path]) {
      selectSingleEntry(entry);
    }
  }

  function isEntrySelected(entry: RemoteFileEntry) {
    return Boolean(selectedEntriesByPath[normalizeRemotePath(entry.path)]);
  }

  function selectionMenuEntries(entry: RemoteFileEntry) {
    if (!isEntrySelected(entry)) {
      return [];
    }
    return selectedEntries.length > 1 ? selectedEntries : [];
  }

  function renderRows() {
    const { startIndex, endIndexExclusive } = rowWindow;
    const indices = new Set<number>();
    for (let index = startIndex; index < endIndexExclusive; index += 1) indices.add(index);
    // A focused button, drag source or open menu must survive scrolling.
    for (const path of [focusedPath, menuPath, dragPath]) {
      if (!path) continue;
      const index = indexByPath.get(normalizeRemotePath(path));
      if (index === undefined) continue;
      indices.add(index);
      if (path === focusedPath) {
        // Tab and Shift+Tab must still reach adjacent files after a wheel scroll.
        for (const direction of [-1, 1]) {
          let neighbor = index + direction;
          if (visibleRows[neighbor]?.empty) neighbor += direction;
          if (visibleRows[neighbor]) indices.add(neighbor);
        }
      }
    }

    const rendered: ReactNode[] = [];
    let nextIndex = 0;
    function padTo(index: number) {
      if (index > nextIndex) {
        const height = (index - nextIndex) * fileRowHeight;
        rendered.push(<div key={`gap-${index}`} aria-hidden="true" style={{ height }} />);
      }
    }
    for (const index of [...indices].sort((a, b) => a - b)) {
      padTo(index);
      nextIndex = index + 1;
      const { entry, depth, empty } = visibleRows[index];
      if (empty) {
        rendered.push(
          <div className="remote-file-empty-row" key={`empty-${entry.path}`} style={{ paddingLeft: `${38 + depth * 16}px` }}>
            {t("空文件夹", "Empty folder")}
          </div>,
        );
        continue;
      }
      const isDirectory = entry.type === "directory";
      const expanded = Boolean(expandedDirectories[entry.path]);
      const isActiveDirectory = isDirectory && entry.path === activeDirectoryPath;
      const isLocatedDirectory = entry.path === locatedDirectoryPath;
      const isSelected = isEntrySelected(entry);
      rendered.push(
        <ContextMenu.Root key={entry.path} onOpenChange={(open) => setMenuPath(open ? entry.path : null)}>
          <ContextMenu.Trigger asChild>
            <button
              className={`remote-file-row ${isSelected ? "is-selected" : ""} ${
                isActiveDirectory ? "is-active-directory" : ""
              } ${
                isLocatedDirectory ? "is-located" : ""
              } ${
                effectiveDropTargetPath === entry.path ? "is-drop-target" : ""
              }`}
              data-remote-file-path={entry.path}
              data-remote-file-drop-target={isDirectory ? entry.path : undefined}
              draggable
              ref={(element) => {
                if (element) {
                  remoteFileRowRefs.current.set(entry.path, element);
                } else {
                  remoteFileRowRefs.current.delete(entry.path);
                }
              }}
              style={{
                paddingLeft: `${8 + depth * 16}px`,
                ...(isLocatedDirectory ? { background: "var(--mx-active)", color: "var(--mx-text)" } : {}),
              }}
              type="button"
              aria-describedby={remoteFileInfoTarget?.cacheKey === remoteFileInfoCacheKey(connectionId, entry.path)
                ? remoteFileInfoTooltipId
                : undefined}
              aria-pressed={isSelected}
              aria-current={isLocatedDirectory ? "location" : isActiveDirectory ? "page" : undefined}
              onClick={(event) => handleEntryClick(event, entry, isDirectory)}
              onBlur={(event) => {
                // Blur fires before the next button receives focus. Keep the
                // destination mounted across that intermediate render.
                const next = event.relatedTarget;
                setFocusedPath(next instanceof HTMLElement && fileListRef.current?.contains(next)
                  ? next.dataset.remoteFilePath ?? null
                  : null);
                if (!event.currentTarget.matches(":hover")) {
                  closeRemoteFileInfo();
                }
              }}
              onContextMenu={() => {
                closeRemoteFileInfo();
                handleEntryContextMenu(entry);
              }}
              onDoubleClick={() => {
                if (!isDirectory) {
                  onOpenFile?.(entry);
                }
              }}
              onDragEnd={() => {
                setDragPath(null);
                onDownloadEntry?.(entry);
              }}
              onDragEnter={(event) => {
                if (isDirectory) {
                  handleLocalDragEnter(event, entry.path);
                }
              }}
              onDragLeave={(event) => {
                if (isDirectory) {
                  handleLocalDragLeave(event, entry.path);
                }
              }}
              onDragOver={(event) => {
                if (isDirectory) {
                  handleLocalDragOver(event, entry.path);
                }
              }}
              onDragStart={(event) => handleRemoteDragStart(event, entry)}
              onFocus={(event) => {
                setFocusedPath(entry.path);
                scheduleRemoteFileInfo(entry, event.currentTarget);
              }}
              onMouseEnter={(event) => scheduleRemoteFileInfo(entry, event.currentTarget)}
              onMouseLeave={(event) => {
                if (document.activeElement !== event.currentTarget) {
                  closeRemoteFileInfo();
                }
              }}
              onDrop={(event) => {
                if (isDirectory) {
                  handleDropUpload(event, entry.path);
                }
              }}
            >
              {isDirectory ? (
                expanded ? <ChevronDown className="ui-icon" aria-hidden="true" /> : <ChevronRight className="ui-icon" aria-hidden="true" />
              ) : (
                <span className="remote-file-spacer" />
              )}
              <RemoteFileIcon entry={entry} expanded={expanded} />
              <span className="remote-file-name">{entry.name}</span>
              {visibleLoadingPath === entry.path ? <RefreshCw className="ui-icon spin" aria-hidden="true" /> : null}
            </button>
          </ContextMenu.Trigger>
          <ContextMenu.Portal>
            <ContextMenu.Content className="context-menu-content">
              {isDirectory ? renderDirectoryMenu(entry) : renderFileMenu(entry)}
            </ContextMenu.Content>
          </ContextMenu.Portal>
        </ContextMenu.Root>,
      );
    }
    padTo(visibleRows.length);
    return rendered;
  }

  function renderFileMenu(entry: RemoteFileEntry) {
    const parentPath = remotePathParent(entry.path);
    const menuEntries = selectionMenuEntries(entry);
    if (menuEntries.length > 0) {
      return renderSelectionMenu(menuEntries);
    }

    return (
      <>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onOpenFile?.(entry)}>
          <FileText className="ui-icon" aria-hidden="true" />
          {t("打开", "Open")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onDownloadEntry?.(entry)}>
          <Download className="ui-icon" aria-hidden="true" />
          {t("下载", "Download")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onUploadFile?.(parentPath)}>
          <Upload className="ui-icon" aria-hidden="true" />
          {t("上传文件", "Upload files")}
        </ContextMenu.Item>
        <ContextMenu.Separator className="context-menu-separator" />
        <ContextMenu.Item className="context-menu-item" onSelect={() => onRenameEntry?.(entry)}>
          <Pencil className="ui-icon" aria-hidden="true" />
          {t("重命名", "Rename")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onCopyPath?.(entry.path)}>
          <Clipboard className="ui-icon" aria-hidden="true" />
          {t("复制绝对路径", "Copy absolute path")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onShowProperties?.(entry)}>
          <Info className="ui-icon" aria-hidden="true" />
          {t("查看属性", "Properties")}
        </ContextMenu.Item>
        <ContextMenu.Separator className="context-menu-separator" />
        <ContextMenu.Item className="context-menu-item danger" onSelect={() => onDeleteEntry?.(entry)}>
          <Trash2 className="ui-icon" aria-hidden="true" />
          {t("删除", "Delete")}
        </ContextMenu.Item>
      </>
    );
  }

  function renderDirectoryMenu(entry: RemoteFileEntry) {
    const menuEntries = selectionMenuEntries(entry);
    if (menuEntries.length > 0) {
      return renderSelectionMenu(menuEntries);
    }

    return (
      <>
        <ContextMenu.Item
          className="context-menu-item"
          onSelect={() => {
            setExpandedDirectories((current) => ({ ...current, [entry.path]: true }));
            void loadDirectory(entry.path, true);
          }}
        >
          <RefreshCw className="ui-icon" aria-hidden="true" />
          {t("刷新", "Refresh")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onUploadFile?.(entry.path)}>
          <Upload className="ui-icon" aria-hidden="true" />
          {t("上传文件", "Upload files")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onUploadDirectory?.(entry.path)}>
          <Upload className="ui-icon" aria-hidden="true" />
          {t("上传文件夹", "Upload folder")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onCreateFile?.(entry.path)}>
          <FilePlus className="ui-icon" aria-hidden="true" />
          {t("新建文件", "New file")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onCreateDirectory?.(entry.path)}>
          <FolderPlus className="ui-icon" aria-hidden="true" />
          {t("新建文件夹", "New folder")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onDownloadEntry?.(entry)}>
          <Download className="ui-icon" aria-hidden="true" />
          {t("下载目录", "Download folder")}
        </ContextMenu.Item>
        <ContextMenu.Separator className="context-menu-separator" />
        <ContextMenu.Item className="context-menu-item" onSelect={() => onRenameEntry?.(entry)}>
          <Pencil className="ui-icon" aria-hidden="true" />
          {t("重命名", "Rename")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onCopyPath?.(entry.path)}>
          <Clipboard className="ui-icon" aria-hidden="true" />
          {t("复制绝对路径", "Copy absolute path")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onShowProperties?.(entry)}>
          <Info className="ui-icon" aria-hidden="true" />
          {t("查看属性", "Properties")}
        </ContextMenu.Item>
        <ContextMenu.Separator className="context-menu-separator" />
        <ContextMenu.Item className="context-menu-item danger" onSelect={() => onDeleteEntry?.(entry)}>
          <Trash2 className="ui-icon" aria-hidden="true" />
          {t("删除", "Delete")}
        </ContextMenu.Item>
      </>
    );
  }

  function renderSelectionMenu(entries: RemoteFileEntry[]) {
    if (entries.length === 0) {
      return null;
    }
    return (
      <>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onDownloadEntries?.(entries)}>
          <Download className="ui-icon" aria-hidden="true" />
          {t("下载所选", "Download selected")} {entries.length.toString()} {t("项", " items")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item danger" onSelect={() => onDeleteEntries?.(entries)}>
          <Trash2 className="ui-icon" aria-hidden="true" />
          {t("删除所选", "Delete selected")} {entries.length.toString()} {t("项", " items")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item" onSelect={clearSelection}>
          <X className="ui-icon" aria-hidden="true" />
          {t("清空选择", "Clear selection")}
        </ContextMenu.Item>
      </>
    );
  }

  function renderBlankMenu() {
    return (
      <>
        <ContextMenu.Item className="context-menu-item" onSelect={() => void loadDirectory(activeDirectoryPath, true)}>
          <RefreshCw className="ui-icon" aria-hidden="true" />
          {t("刷新当前目录", "Refresh folder")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onUploadFile?.(activeDirectoryPath)}>
          <Upload className="ui-icon" aria-hidden="true" />
          {t("上传文件", "Upload files")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onUploadDirectory?.(activeDirectoryPath)}>
          <Upload className="ui-icon" aria-hidden="true" />
          {t("上传文件夹", "Upload folder")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onCreateFile?.(activeDirectoryPath)}>
          <FilePlus className="ui-icon" aria-hidden="true" />
          {t("新建文件", "New file")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onCreateDirectory?.(activeDirectoryPath)}>
          <FolderPlus className="ui-icon" aria-hidden="true" />
          {t("新建文件夹", "New folder")}
        </ContextMenu.Item>
        <ContextMenu.Item className="context-menu-item" onSelect={() => onDownloadEntry?.(currentDirectoryEntry())}>
          <Download className="ui-icon" aria-hidden="true" />
          {t("下载当前目录", "Download current folder")}
        </ContextMenu.Item>
        <ContextMenu.Separator className="context-menu-separator" />
        <ContextMenu.Item className="context-menu-item" onSelect={() => onCopyPath?.(activeDirectoryPath)}>
          <Clipboard className="ui-icon" aria-hidden="true" />
          {t("复制当前路径", "Copy current path")}
        </ContextMenu.Item>
      </>
    );
  }

  function handleLocalDragEnter(event: DragEvent<HTMLElement>, path: string) {
    if (!hasLocalFileDrop(event.dataTransfer)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setDropTargetPath(path);
  }

  function handleLocalDragLeave(event: DragEvent<HTMLElement>, path: string) {
    if (!hasLocalFileDrop(event.dataTransfer)) {
      return;
    }
    event.stopPropagation();
    if (dropTargetPath !== path) {
      return;
    }
    const related = event.relatedTarget;
    if (related instanceof Node && event.currentTarget.contains(related)) {
      return;
    }
    setDropTargetPath(null);
  }

  function handleLocalDragOver(event: DragEvent<HTMLElement>, path: string) {
    if (!hasLocalFileDrop(event.dataTransfer)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
    if (dropTargetPath !== path) {
      setDropTargetPath(path);
    }
  }

  function handleRemoteDragStart(event: DragEvent<HTMLElement>, entry: RemoteFileEntry) {
    setDragPath(entry.path);
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData("text/plain", entry.path);
    event.dataTransfer.setData("application/x-mxterm-remote-file", JSON.stringify(entry));
  }

  function handleDropUpload(event: DragEvent<HTMLElement>, path: string) {
    if (!hasLocalFileDrop(event.dataTransfer)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setDropTargetPath(null);
    void extractUploadItems(event.dataTransfer)
      .then((items) => {
        if (items.length > 0) {
          onUploadItems?.(path, items);
        }
      })
      .catch((error: unknown) => {
        setError(formatError(error));
      });
  }

  function clearLoadingIndicatorTimer() {
    if (loadingIndicatorTimerRef.current) {
      clearTimeout(loadingIndicatorTimerRef.current);
      loadingIndicatorTimerRef.current = null;
    }
  }
}

export const RemoteFilePanel = memo(RemoteFilePanelComponent, areRemoteFilePanelPropsEqual);

function areRemoteFilePanelPropsEqual(previous: RemoteFilePanelProps, next: RemoteFilePanelProps) {
  if (!previous.active && !next.active) {
    return previous.connection?.id === next.connection?.id && previous.stateKey === next.stateKey;
  }
  return false;
}

function FilePanelShell({
  children,
  disabled = false,
  hasExpandedDirectories,
  loading = false,
  path,
  showHidden,
  terminalPath,
  locatedDirectoryPath,
  canLocateTerminalDirectory,
  uploadMenuOpen,
  onLocateTerminalDirectory,
  onPathSubmit,
  onRefresh,
  onCollapseExpandedDirectories,
  onCreateDirectory,
  onCreateFile,
  onCopyCurrentPath,
  onToggleHidden,
  onToggleUploadMenu,
  onUploadDirectory,
  onUploadFile,
}: {
  children: ReactNode;
  disabled?: boolean;
  hasExpandedDirectories: boolean;
  loading?: boolean;
  onCreateDirectory?: (parentPath: string) => void;
  onCreateFile?: (parentPath: string) => void;
  onCopyCurrentPath?: () => void;
  path: string;
  showHidden: boolean;
  terminalPath: string | null;
  locatedDirectoryPath: string | null;
  canLocateTerminalDirectory: boolean;
  uploadMenuOpen: boolean;
  onLocateTerminalDirectory: () => void;
  onPathSubmit: (path: string) => void;
  onRefresh: () => void;
  onCollapseExpandedDirectories: () => void;
  onToggleHidden: () => void;
  onToggleUploadMenu: () => void;
  onUploadDirectory?: (parentPath: string) => void;
  onUploadFile?: (parentPath: string) => void;
}) {
  const [pathInput, setPathInput] = useState(path);
  const isAtTerminalPath = Boolean(
    terminalPath && (terminalPath === "/" ? path === terminalPath : locatedDirectoryPath === terminalPath),
  );
  const terminalLocateLabel = locateTooltipLabel(terminalPath, canLocateTerminalDirectory);
  const parentPath = remotePathParent(path);
  const canNavigateToParent = parentPath !== path;

  useEffect(() => {
    setPathInput(path);
  }, [path]);

  function submitPath(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onPathSubmit(pathInput);
  }

  return (
    <>
      <div className="file-panel-toolbar">
        <div className="file-panel-path-row">
          <Tooltip label={canNavigateToParent ? t("上一级", "Up") : t("已在根目录", "Already at root")}>
            <button
              className="mini-action"
              type="button"
              aria-label={t("打开上一级文件夹", "Open parent folder")}
              disabled={disabled || !canNavigateToParent}
              onClick={() => onPathSubmit(parentPath)}
            >
              <ArrowUp className="ui-icon" aria-hidden="true" />
            </button>
          </Tooltip>
          <form className="path-form" onSubmit={submitPath}>
            <input
              className="path-input"
              disabled={disabled}
              spellCheck={false}
              title={path}
              value={pathInput}
              aria-label={t("远程路径", "Remote path")}
              onChange={(event) => setPathInput(event.target.value)}
            />
          </form>
        </div>
        <div className="file-panel-actions" aria-label={t("文件工具栏", "File toolbar")}>
          <div className="file-panel-action-group">
            <Tooltip label={terminalLocateLabel}>
              <button
                className={`mini-action ${isAtTerminalPath ? "active" : ""}`}
                type="button"
                aria-label={t("定位到当前终端目录", "Go to terminal directory")}
                disabled={disabled || !canLocateTerminalDirectory}
                title={terminalLocateLabel}
                onClick={onLocateTerminalDirectory}
              >
                <Crosshair className="ui-icon" aria-hidden="true" />
              </button>
            </Tooltip>
            <Tooltip label={showHidden ? t("隐藏点文件", "Hide dotfiles") : t("显示点文件", "Show dotfiles")}>
              <button
                className={`mini-action ${showHidden ? "active" : ""}`}
                type="button"
                aria-label={showHidden ? t("隐藏点文件", "Hide dotfiles") : t("显示点文件", "Show dotfiles")}
                disabled={disabled}
                aria-pressed={showHidden}
                onClick={onToggleHidden}
              >
                {showHidden ? (
                  <EyeOff className="ui-icon" aria-hidden="true" />
                ) : (
                  <Eye className="ui-icon" aria-hidden="true" />
                )}
              </button>
            </Tooltip>
            <Tooltip label={hasExpandedDirectories ? t("收起已展开目录", "Collapse all folders") : t("没有可收起的目录", "No expanded folders")}>
              <button
                className="mini-action"
                type="button"
                aria-label={t("收起已展开目录", "Collapse all folders")}
                disabled={disabled || !hasExpandedDirectories}
                onClick={onCollapseExpandedDirectories}
              >
                <ChevronUp className="ui-icon" aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
          <div className="file-panel-action-group">
            <Tooltip label={t("复制当前路径", "Copy current path")}>
              <button className="mini-action" type="button" aria-label={t("复制当前路径", "Copy current path")} disabled={disabled} onClick={onCopyCurrentPath}>
                <Clipboard className="ui-icon" aria-hidden="true" />
              </button>
            </Tooltip>
            <Tooltip label={t("新建文件", "New file")}>
              <button
                className="mini-action"
                type="button"
                aria-label={t("新建文件", "New file")}
                disabled={disabled || !onCreateFile}
                onClick={() => onCreateFile?.(path)}
              >
                <FilePlus className="ui-icon" aria-hidden="true" />
              </button>
            </Tooltip>
            <Tooltip label={t("新建文件夹", "New folder")}>
              <button
                className="mini-action"
                type="button"
                aria-label={t("新建文件夹", "New folder")}
                disabled={disabled || !onCreateDirectory}
                onClick={() => onCreateDirectory?.(path)}
              >
                <FolderPlus className="ui-icon" aria-hidden="true" />
              </button>
            </Tooltip>
            <Tooltip label={t("刷新目录", "Refresh directory")}>
              <button className="mini-action" type="button" aria-label={t("刷新目录", "Refresh directory")} disabled={disabled} onClick={onRefresh}>
                <RefreshCw className={`ui-icon ${loading ? "spin" : ""}`} aria-hidden="true" />
              </button>
            </Tooltip>
            <div className="upload-action-wrap">
              <Tooltip label={t("上传", "Upload")}>
                <button
                  className={`mini-action upload-trigger ${uploadMenuOpen ? "active" : ""}`}
                  type="button"
                  aria-label={t("上传", "Upload")}
                  aria-expanded={uploadMenuOpen}
                  disabled={disabled}
                  onClick={onToggleUploadMenu}
                >
                  <Upload className="ui-icon" aria-hidden="true" />
                  <ChevronDown className="ui-icon chevron" aria-hidden="true" />
                </button>
              </Tooltip>
              {uploadMenuOpen ? (
                <div className="upload-menu" role="menu" aria-label={t("上传选项", "Upload options")}>
                  <button
                    className="upload-menu-item"
                    type="button"
                    disabled={disabled || !onUploadFile}
                    role="menuitem"
                    onClick={() => {
                      onUploadFile?.(path);
                      onToggleUploadMenu();
                    }}
                  >
                    {t("上传文件", "Upload files")}
                  </button>
                  <button
                    className="upload-menu-item"
                    type="button"
                    disabled={disabled || !onUploadDirectory}
                    role="menuitem"
                    onClick={() => {
                      onUploadDirectory?.(path);
                      onToggleUploadMenu();
                    }}
                  >
                    {t("上传文件夹", "Upload folder")}
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
      {children}
    </>
  );
}

function locateTooltipLabel(terminalPath: string | null, canLocateTerminalDirectory: boolean) {
  if (terminalPath) {
    return t("定位到: {0}", "Go to {0}", terminalPath);
  }
  if (canLocateTerminalDirectory) {
    return t("读取当前终端提示符并定位", "Read the terminal prompt and go to its directory");
  }
  return t("当前终端目录未记录", "Terminal directory unknown");
}

async function extractUploadItems(dataTransfer: DataTransfer): Promise<RemoteFileUploadItem[]> {
  const items = Array.from(dataTransfer.items || []);
  if (items.length > 0) {
    const collected = await Promise.all(
      items
        .filter((item) => item.kind === "file")
        .map(async (item) => {
          const entry = (item as unknown as DataTransferItemWithEntry).webkitGetAsEntry?.();
          if (entry) {
            return collectEntryUploadItems(entry, "");
          }
          const file = item.getAsFile();
          return file ? [{ file, relativePath: file.name }] : [];
        }),
    );
    return collected.flat();
  }

  return Array.from(dataTransfer.files || []).map((file) => ({
    file,
    relativePath: relativePathForFile(file),
  }));
}

async function collectEntryUploadItems(
  entry: FileSystemEntryLike,
  prefix: string,
): Promise<RemoteFileUploadItem[]> {
  if (entry.isFile) {
    const file = await readFileEntry(entry as FileSystemFileEntryLike);
    return [{ file, relativePath: `${prefix}${file.name}` }];
  }

  if (!entry.isDirectory) {
    return [];
  }

  const directory = entry as FileSystemDirectoryEntryLike;
  const entries = await readAllDirectoryEntries(directory);
  const nextPrefix = `${prefix}${directory.name}/`;
  const nested = await Promise.all(entries.map((item) => collectEntryUploadItems(item, nextPrefix)));
  return nested.flat();
}

function readFileEntry(entry: FileSystemFileEntryLike) {
  return new Promise<File>((resolve, reject) => {
    entry.file(resolve, reject);
  });
}

function readAllDirectoryEntries(entry: FileSystemDirectoryEntryLike) {
  const reader = entry.createReader();
  const entries: FileSystemEntryLike[] = [];

  return new Promise<FileSystemEntryLike[]>((resolve, reject) => {
    function readNextBatch() {
      reader.readEntries((batch) => {
        if (batch.length === 0) {
          resolve(entries);
          return;
        }
        entries.push(...batch);
        readNextBatch();
      }, reject);
    }

    readNextBatch();
  });
}

function relativePathForFile(file: File) {
  const withRelativePath = file as File & { webkitRelativePath?: string };
  return withRelativePath.webkitRelativePath || file.name;
}

function hasLocalFileDrop(dataTransfer: DataTransfer) {
  const types = Array.from(dataTransfer.types || []).map((type) => type.toLowerCase());
  if (types.includes("application/x-mxterm-remote-file")) {
    return false;
  }
  if (types.includes("files")) {
    return true;
  }
  if (Array.from(dataTransfer.items || []).some((item) => item.kind === "file")) {
    return true;
  }
  return (dataTransfer.files?.length || 0) > 0;
}

function formatError(error: unknown) {
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

function remoteFileInfoCacheKey(connectionId: string | null, path: string) {
  return connectionId ? `${connectionId}\0${normalizeRemotePath(path)}` : "";
}

function previewRemoteFileInfoMetadata(entry: RemoteFileEntry): RemoteFileEntryMetadata {
  return {
    birthtime: 1717710000,
    gid: 1000,
    group: "mxterm",
    mode: entry.type === "directory" ? "755" : "644",
    mtime: 1717712222,
    name: entry.name,
    owner: "preview",
    path: normalizeRemotePath(entry.path),
    size: entry.type === "directory" ? 0 : Math.max(128, entry.name.length * 64),
    type: entry.type,
    uid: 1000,
  };
}

function previewEntriesForPath(path: string) {
  return [...(previewDirectoryEntries[path] || [])];
}

function remotePathName(path: string) {
  const normalizedPath = normalizeRemotePath(path);
  if (normalizedPath === "/") {
    return "/";
  }
  const parts = normalizedPath.split("/").filter(Boolean);
  return parts[parts.length - 1] || normalizedPath;
}
