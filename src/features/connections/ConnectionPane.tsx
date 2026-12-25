import { t } from "../../shared/i18n/language";
import { useLanguage } from "../../shared/i18n/useLanguage";
import * as ContextMenu from "@radix-ui/react-context-menu";
import * as Dialog from "@radix-ui/react-dialog";
import {
  FormEvent,
  memo,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  Check,
  Clock3,
  Copy,
  Folder,
  FolderPlus,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Star,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";

import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import { Tooltip } from "../../shared/ui/Tooltip";
import { useEventCallback } from "../../shared/ui/useEventCallback";
import { ConnectionSystemLogo } from "./ConnectionSystemLogo";
import type { ConnectionProfile } from "./connectionTypes";
import { connectionTimestampOf, sortConnectionsByRecent } from "./connectionSearch";

interface ConnectionPaneProps {
  connections: ConnectionProfile[];
  error: string | null;
  loading: boolean;
  onCreate: (groupName?: string) => void;
  onConnect: (connection: ConnectionProfile) => void;
  onDelete: (connection: ConnectionProfile) => void | Promise<void>;
  onDuplicate: (connection: ConnectionProfile) => void;
  onEdit: (connection: ConnectionProfile) => void;
  onGroupCatalogChange?: (catalog: {
    assignments: ConnectionGroupAssignments;
    groups: CustomGroup[];
  }) => void;
  onMoveConnectionToGroup: (connection: ConnectionProfile, groupName: string | null) => void | Promise<void>;
  onOpen: (connection: ConnectionProfile) => void;
  onOpenSearch: () => void;
  onOpenSettings: () => void;
  onPreloadCreate?: () => void;
  onPreloadSettings?: () => void;
  onRefresh: () => void;
  onSelect: (connection: ConnectionProfile) => void;
  onToggleFavorite: (connection: ConnectionProfile) => void | Promise<void>;
  recentConnectionLimit: number;
  selectedId: string | null;
}

type SystemFolderId = "favorites" | "recent";
type FolderId = SystemFolderId | `group-${string}`;
type DropTargetId = "root" | `group-${string}`;
type ConnectionGroupAssignments = Record<string, string>;

interface MouseDragState {
  active: boolean;
  connectionId: string;
  currentX: number;
  currentY: number;
  grabOffsetX: number;
  grabOffsetY: number;
  previewWidth: number;
  startX: number;
  startY: number;
}

interface SystemFolder {
  id: SystemFolderId;
  color: string;
  icon: LucideIcon;
  label: string;
}

interface CustomGroup {
  id: string;
  color: string;
  name: string;
  parentId?: string | null;
}

type DeleteRequest =
  | { type: "connection"; connection: ConnectionProfile }
  | { type: "group"; group: CustomGroup };

const systemFolders: SystemFolder[] = [
  { id: "favorites", color: "#64748b", icon: Star, get label() { return t("收藏", "Favorites"); } },
  { id: "recent", color: "#64748b", icon: Clock3, get label() { return t("最近", "Recent"); } },
];

const customGroupStorageKey = "mxterm.connectionGroups.v2";
const expandedFolderStorageKey = "mxterm.connectionExpandedFolders.v1";
const groupPalette = ["#64748b", "#2563eb", "#4f7d63", "#c47c2c", "#8b5cf6", "#d14d72"];
const connectionDragDataType = "application/x-mxterm-connection-id";

export const ConnectionPane = memo(ConnectionPaneComponent);

function ConnectionPaneComponent({
  connections,
  error,
  loading,
  onCreate,
  onConnect,
  onDelete,
  onDuplicate,
  onEdit,
  onGroupCatalogChange,
  onMoveConnectionToGroup,
  onOpen,
  onOpenSearch,
  onOpenSettings,
  onPreloadCreate,
  onPreloadSettings,
  onRefresh,
  onSelect,
  onToggleFavorite,
  recentConnectionLimit,
  selectedId,
}: ConnectionPaneProps) {
  useLanguage();
  const [customGroups, setCustomGroups] = useState<CustomGroup[]>(readStoredGroups);
  const connectionGroups = useMemo(
    () => buildConnectionGroupAssignments(connections, customGroups),
    [connections, customGroups],
  );
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [creatingGroupParentId, setCreatingGroupParentId] = useState<string | null>(null);
  const [groupDraft, setGroupDraft] = useState("");
  const [groupColorDraft, setGroupColorDraft] = useState(groupPalette[0]);
  const [deleteRequest, setDeleteRequest] = useState<DeleteRequest | null>(null);
  const [draggingConnectionId, setDraggingConnectionId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<DropTargetId | null>(null);
  const [mouseDrag, setMouseDrag] = useState<MouseDragState | null>(null);
  const [quickSelectedId, setQuickSelectedId] = useState<string | null>(null);
  const [expandedFolders, setExpandedFolders] = useState<Record<FolderId, boolean>>(
    readStoredExpandedFolders,
  );

  const catalog = useMemo(
    () => buildCatalog(connections, recentConnectionLimit),
    [connections, recentConnectionLimit],
  );
  const customGroupIds = useMemo(
    () => new Set(customGroups.map((group) => group.id)),
    [customGroups],
  );
  const customGroupNames = useMemo(
    () =>
      new Set(
        customGroups
          .map((group) => normalizeGroupName(group.name))
          .filter(Boolean),
      ),
    [customGroups],
  );
  const topLevelCustomGroups = useMemo(
    () =>
      customGroups.filter(
        (group) => !group.parentId || !customGroupIds.has(group.parentId),
      ),
    [customGroups, customGroupIds],
  );
  const ungroupedConnections = useMemo(
    () =>
      connections.filter((connection) => !customGroupNames.has(connectionGroups[connection.id] || "")),
    [connections, connectionGroups, customGroupNames],
  );
  const draggedConnection = mouseDrag?.active
    ? connections.find((connection) => connection.id === mouseDrag.connectionId) || null
    : null;

  useEffect(() => {
    writeStoredGroups(customGroups);
  }, [customGroups]);

  useEffect(() => {
    writeStoredExpandedFolders(expandedFolders);
  }, [expandedFolders]);

  useEffect(() => {
    setCustomGroups((groups) => mergeProfileGroups(groups, connections));
  }, [connections]);

  useEffect(() => {
    onGroupCatalogChange?.({
      assignments: connectionGroups,
      groups: customGroups,
    });
  }, [connectionGroups, customGroups, onGroupCatalogChange]);

  useEffect(() => {
    if (!mouseDrag) {
      return;
    }

    const currentDrag = mouseDrag;

    function handleMouseMove(event: MouseEvent) {
      const active = currentDrag.active || mouseDragDistance(currentDrag, event) > 6;

      if (!active) {
        return;
      }

      event.preventDefault();
      setDraggingConnectionId(currentDrag.connectionId);
      setDropTargetId(getDropTargetFromPoint(event.clientX, event.clientY));

      setMouseDrag((drag) =>
        drag
          ? {
              ...drag,
              active: true,
              currentX: event.clientX,
              currentY: event.clientY,
            }
          : drag,
      );
    }

    function handleMouseUp(event: MouseEvent) {
      const active = currentDrag.active || mouseDragDistance(currentDrag, event) > 6;

      if (active) {
        const targetId = getDropTargetFromPoint(event.clientX, event.clientY);

        if (targetId) {
          moveConnectionToDropTarget(currentDrag.connectionId, targetId);
          return;
        }
      }

      finishConnectionDrag();
    }

    window.addEventListener("mousemove", handleMouseMove, { passive: false });
    window.addEventListener("mouseup", handleMouseUp);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [mouseDrag]);

  const rowActions = {
    selectQuickConnection: useEventCallback(selectQuickConnection),
    selectTreeConnection: useEventCallback(selectTreeConnection),
    connectQuickConnection: useEventCallback(connectQuickConnection),
    requestDeleteConnection: useEventCallback(requestDeleteConnection),
    finishConnectionDrag: useEventCallback(finishConnectionDrag),
    beginConnectionDrag: useEventCallback(beginConnectionDrag),
    beginMouseConnectionDrag: useEventCallback(beginMouseConnectionDrag),
  };

  return (
    <>
      <aside className="connection-pane app-sidebar" aria-label={t("连接仓库", "Connections")}>
        <section className="pane-scroll connection-tree" aria-label={t("连接树", "Connection tree")}>
          {loading ? <p className="pane-note">{t("加载连接中...", "Loading connections…")}</p> : null}
          {error ? <p className="pane-error">{error}</p> : null}

          <div className="tree-block" aria-label={t("固定分组", "Pinned groups")}>
            {systemFolders.map((folder) => (
              <TreeFolder
                color={folder.color}
                connections={catalog[folder.id]}
                expanded={expandedFolders[folder.id]}
                icon={folder.icon}
                key={folder.id}
                label={folder.label}
                onDuplicate={onDuplicate}
                onEdit={onEdit}
                onOpen={onOpen}
                onSelect={rowActions.selectQuickConnection}
                onToggleFavorite={onToggleFavorite}
                onCreateConnection={() => onCreate()}
                onCreateGroup={() => beginCreateGroup(null)}
                onConnect={rowActions.connectQuickConnection}
                onDeleteConnection={rowActions.requestDeleteConnection}
                onConnectionDragEnd={rowActions.finishConnectionDrag}
                onConnectionDragStart={rowActions.beginConnectionDrag}
                onMouseConnectionDragStart={rowActions.beginMouseConnectionDrag}
                onToggle={() => toggleFolder(folder.id)}
                selectedId={quickSelectedId}
              />
            ))}
          </div>

          <div className="tree-section-head">
            <span>{t("连接", "Connections")}</span>
            <div className="toolbar-actions">
              <Tooltip label={t("搜索连接", "Search connections")}>
                <button className="mini-action" type="button" aria-label={t("搜索连接", "Search connections")} onClick={onOpenSearch}>
                  <Search className="ui-icon" aria-hidden="true" />
                </button>
              </Tooltip>
              <Tooltip label={t("刷新连接", "Refresh connections")}>
                <button className="mini-action" type="button" aria-label={t("刷新连接", "Refresh connections")} onClick={onRefresh}>
                  <RefreshCw className="ui-icon" aria-hidden="true" />
                </button>
              </Tooltip>
              <Tooltip label={t("新增分组", "Add group")}>
                <button
                  className="mini-action"
                  type="button"
                  aria-label={t("新增分组", "Add group")}
                  onClick={() => beginCreateGroup(null)}
                >
                  <FolderPlus className="ui-icon" aria-hidden="true" />
                </button>
              </Tooltip>
              <Tooltip label={t("新增连接", "Add connection")}>
                <button
                  className="mini-action"
                  type="button"
                  aria-label={t("新增连接", "Add connection")}
                  onFocus={onPreloadCreate}
                  onClick={() => onCreate()}
                  onPointerDown={onPreloadCreate}
                  onPointerEnter={onPreloadCreate}
                >
                  <Plus className="ui-icon" aria-hidden="true" />
                </button>
              </Tooltip>
            </div>
          </div>

          <div className="tree-block" aria-label={t("自定义分组", "Custom groups")}>
            {topLevelCustomGroups.map((group) => renderCustomGroup(group))}
          </div>

          <div
            className={`tree-block root-connections ${dropTargetId === "root" ? "drop-target" : ""}`}
            aria-label={t("未分组连接", "Ungrouped connections")}
            data-drop-target-id="root"
            onDragLeave={clearDropTarget}
            onDragOver={(event) => activateDropTarget(event, "root")}
            onDrop={dropConnectionToRoot}
          >
            {ungroupedConnections.map((connection) => (
              <ConnectionTreeLeaf
                connection={connection}
                key={connection.id}
                dragging={connection.id === draggingConnectionId}
                onDelete={rowActions.requestDeleteConnection}
                onDragEnd={rowActions.finishConnectionDrag}
                onDragStart={rowActions.beginConnectionDrag}
                onMouseDragStart={rowActions.beginMouseConnectionDrag}
                onConnect={onConnect}
                onDuplicate={onDuplicate}
                onEdit={onEdit}
                onOpen={onOpen}
                onSelect={rowActions.selectTreeConnection}
                onToggleFavorite={onToggleFavorite}
                selected={connection.id === selectedId}
              />
            ))}
            {ungroupedConnections.length === 0 && draggingConnectionId ? (
              <div className="drop-empty">{t("拖到这里取消分组", "Drop here to ungroup")}</div>
            ) : null}
          </div>
        </section>

        <footer className="settings-foot">
          <Tooltip label={t("设置", "Settings")}>
            <button
              className="icon-button settings-entry-button"
              type="button"
              aria-label={t("设置", "Settings")}
              onClick={onOpenSettings}
              onFocus={onPreloadSettings}
              onPointerEnter={onPreloadSettings}
            >
              <Settings className="ui-icon" aria-hidden="true" />
              <span>{t("设置", "Settings")}</span>
            </button>
          </Tooltip>
        </footer>

        {draggedConnection && mouseDrag ? (
          <div
            className="connection-drag-preview"
            style={{
              transform: `translate(${mouseDrag.currentX - mouseDrag.grabOffsetX}px, ${mouseDrag.currentY - mouseDrag.grabOffsetY}px)`,
              width: `${mouseDrag.previewWidth}px`,
            }}
          >
            <ConnectionSystemLogo connection={draggedConnection} compact decorative />
            <span>
              <strong>{draggedConnection.name}</strong>
              <small>{formatAddress(draggedConnection)}</small>
            </span>
          </div>
        ) : null}
      </aside>

      {renderGroupDialog()}
      {renderDeleteConfirmDialog()}
    </>
  );

  function renderGroupDialog() {
    const parentGroup = creatingGroupParentId
      ? customGroups.find((group) => group.id === creatingGroupParentId)
      : null;

    return (
      <Dialog.Root
        open={creatingGroup}
        onOpenChange={(open) => {
          if (!open) {
            resetGroupForm();
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-backdrop" />
          <Dialog.Content
            asChild
            onInteractOutside={(event) => event.preventDefault()}
            onPointerDownOutside={(event) => event.preventDefault()}
          >
            <form className="group-dialog" onSubmit={saveGroup}>
              <header className="dialog-head">
                <div className="dialog-title-group">
                  <Dialog.Title asChild>
                    <strong>{editingGroupId ? t("编辑分组", "Edit group") : t("新增分组", "Add group")}</strong>
                  </Dialog.Title>
                  <Dialog.Description className={parentGroup ? "dialog-subtitle" : "sr-only"}>
                    {parentGroup ? t("归入“{0}”", "Move to “{0}”", parentGroup.name) : t("创建连接分组", "Create group")}
                  </Dialog.Description>
                </div>
                <Dialog.Close asChild>
                  <button className="icon-button dialog-close-button" type="button" aria-label={t("关闭", "Close")}>
                    <X className="ui-icon" aria-hidden="true" />
                  </button>
                </Dialog.Close>
              </header>

              <div className="dialog-body group-dialog-body">
                <label>
                  <span>{t("名称", "Name")}</span>
                  <input
                    aria-label={t("分组名称", "Group name")}
                    autoFocus
                    placeholder={t("分组名称", "Group name")}
                    value={groupDraft}
                    onChange={(event) => setGroupDraft(event.target.value)}
                  />
                </label>
                <div className="group-dialog-colors">
                  <span>{t("颜色", "Color")}</span>
                  <div className="group-color-row" aria-label={t("分组颜色", "Group color")}>
                    {groupPalette.map((color) => (
                      <button
                        className={`color-swatch ${groupColorDraft === color ? "active" : ""}`}
                        key={color}
                        style={{ "--group-color": color } as CSSProperties}
                        type="button"
                        aria-label={t("选择颜色 {0}", "Select color {0}", color)}
                        onClick={() => setGroupColorDraft(color)}
                      />
                    ))}
                  </div>
                </div>
              </div>

              <footer className="dialog-actions group-dialog-actions">
                <span />
                <Dialog.Close asChild>
                  <button type="button">
                    <X className="ui-icon" aria-hidden="true" />
                    <span>{t("取消", "Cancel")}</span>
                  </button>
                </Dialog.Close>
                <button className="primary-button" type="submit">
                  <Check className="ui-icon" aria-hidden="true" />
                  <span>{editingGroupId ? t("更新", "Update") : t("保存", "Save")}</span>
                </button>
              </footer>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }

  function renderDeleteConfirmDialog() {
    return (
      <ConfirmDialog
        confirmLabel={t("删除", "Delete")}
        description={deleteRequestDescription(deleteRequest)}
        open={Boolean(deleteRequest)}
        title={deleteRequestTitle(deleteRequest)}
        onConfirm={confirmDeleteRequest}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteRequest(null);
          }
        }}
      />
    );
  }

  function renderCustomGroup(group: CustomGroup): ReactNode {
    const folderId: FolderId = `group-${group.id}`;
    const childGroups = customGroups.filter((item) => item.parentId === group.id);

    return (
      <TreeFolder
        color={group.color}
        expanded={expandedFolders[folderId] ?? true}
        icon={Folder}
        key={group.id}
        label={group.name}
        folderDropTargetId={folderId}
        draggingConnectionId={draggingConnectionId}
        dropTargetId={dropTargetId}
        onDuplicate={onDuplicate}
        onEdit={onEdit}
        onOpen={onOpen}
        onSelect={rowActions.selectTreeConnection}
        onToggleFavorite={onToggleFavorite}
        onCreateConnection={() => onCreate(normalizeGroupName(group.name))}
        onCreateGroup={() => beginCreateGroup(group.id)}
        onConnect={onConnect}
        onDeleteConnection={rowActions.requestDeleteConnection}
        onConnectionDragEnd={rowActions.finishConnectionDrag}
        onConnectionDragStart={rowActions.beginConnectionDrag}
        onMouseConnectionDragStart={rowActions.beginMouseConnectionDrag}
        onDragLeave={clearDropTarget}
        onDragOver={(event) => activateDropTarget(event, `group-${group.id}`)}
        onDropConnection={(connectionId) => assignConnectionToGroup(connectionId, group.id)}
        onEditGroup={() => beginEditGroup(group)}
        onDeleteGroup={() => requestDeleteGroup(group)}
        onToggle={() => toggleFolder(folderId)}
        selectedId={selectedId}
        connections={connections.filter(
          (connection) => connectionGroups[connection.id] === normalizeGroupName(group.name),
        )}
        nestedContent={
          <>
            {childGroups.map((childGroup) => renderCustomGroup(childGroup))}
          </>
        }
      />
    );
  }

  function toggleFolder(id: FolderId) {
    setExpandedFolders((folders) => ({
      ...folders,
      [id]: !(folders[id] ?? true),
    }));
  }

  function selectQuickConnection(connection: ConnectionProfile) {
    setQuickSelectedId(connection.id);
  }

  function connectQuickConnection(connection: ConnectionProfile) {
    setQuickSelectedId(connection.id);
    onConnect(connection);
  }

  function selectTreeConnection(connection: ConnectionProfile) {
    setQuickSelectedId(null);
    onSelect(connection);
  }

  function beginConnectionDrag(event: DragEvent<HTMLElement>, connection: ConnectionProfile) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(connectionDragDataType, connection.id);
    event.dataTransfer.setData("text/plain", connection.id);
    setDraggingConnectionId(connection.id);
  }

  function beginMouseConnectionDrag(
    event: ReactMouseEvent<HTMLElement>,
    connection: ConnectionProfile,
  ) {
    if (event.button !== 0) {
      return;
    }

    const bounds = event.currentTarget.getBoundingClientRect();

    setMouseDrag({
      active: false,
      connectionId: connection.id,
      currentX: event.clientX,
      currentY: event.clientY,
      grabOffsetX: event.clientX - bounds.left,
      grabOffsetY: event.clientY - bounds.top,
      previewWidth: bounds.width,
      startX: event.clientX,
      startY: event.clientY,
    });
  }

  function finishConnectionDrag() {
    setDraggingConnectionId(null);
    setDropTargetId(null);
    setMouseDrag(null);
  }

  function activateDropTarget(event: DragEvent<HTMLElement>, targetId: DropTargetId) {
    if (!isConnectionDrag(event)) {
      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropTargetId(targetId);
  }

  function clearDropTarget() {
    setDropTargetId(null);
  }

  function assignConnectionToGroup(connectionId: string, groupId: string) {
    const connection = connections.find((item) => item.id === connectionId);
    const group = customGroups.find((item) => item.id === groupId);
    const groupName = normalizeGroupName(group?.name);
    if (connection && groupName) {
      void onMoveConnectionToGroup(connection, groupName);
    }
    finishConnectionDrag();
  }

  function moveConnectionToDropTarget(connectionId: string, targetId: DropTargetId) {
    if (targetId === "root") {
      const connection = connections.find((item) => item.id === connectionId);
      if (connection) {
        void onMoveConnectionToGroup(connection, null);
      }
      finishConnectionDrag();
      return;
    }

    assignConnectionToGroup(connectionId, targetId.slice("group-".length));
  }

  function dropConnectionToRoot(event: DragEvent<HTMLDivElement>) {
    if (!isConnectionDrag(event)) {
      return;
    }

    event.preventDefault();
    const connectionId = getDraggedConnectionId(event) || draggingConnectionId;

    if (!connectionId) {
      finishConnectionDrag();
      return;
    }

    moveConnectionToDropTarget(connectionId, "root");
  }

  function beginCreateGroup(parentId: string | null = null) {
    setEditingGroupId(null);
    setCreatingGroupParentId(parentId);
    setGroupDraft("");
    setGroupColorDraft(groupPalette[0]);
    setCreatingGroup(true);
    if (parentId) {
      setExpandedFolders((folders) => ({
        ...folders,
        [`group-${parentId}`]: true,
      }));
    }
  }

  function beginEditGroup(group: CustomGroup) {
    setEditingGroupId(group.id);
    setCreatingGroupParentId(group.parentId || null);
    setGroupDraft(group.name);
    setGroupColorDraft(group.color);
    setCreatingGroup(true);
  }

  function saveGroup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = groupDraft.trim();

    if (!name) {
      return;
    }

    const hasDuplicateName = customGroups.some(
      (group) =>
        normalizeGroupName(group.name) === name &&
        group.id !== editingGroupId,
    );

    if (hasDuplicateName) {
      resetGroupForm();
      return;
    }

    const editingGroup = editingGroupId
      ? customGroups.find((group) => group.id === editingGroupId)
      : null;
    const previousName = normalizeGroupName(editingGroup?.name);

    setCustomGroups((groups) => {
      if (editingGroupId) {
        return groups.map((group) =>
          group.id === editingGroupId ? { ...group, color: groupColorDraft, name } : group,
        );
      }

      return [
        ...groups,
        {
          color: groupColorDraft,
          id: Date.now().toString(),
          name,
          parentId: creatingGroupParentId,
        },
      ];
    });

    if (editingGroup && previousName && previousName !== name) {
      connections.forEach((connection) => {
        if (connectionGroups[connection.id] === previousName) {
          void onMoveConnectionToGroup(connection, name);
        }
      });
    }

    resetGroupForm();
  }

  function requestDeleteConnection(connection: ConnectionProfile) {
    setDeleteRequest({ type: "connection", connection });
  }

  function requestDeleteGroup(group: CustomGroup) {
    setDeleteRequest({ type: "group", group });
  }

  async function confirmDeleteRequest() {
    if (!deleteRequest) {
      return;
    }

    if (deleteRequest.type === "connection") {
      await onDelete(deleteRequest.connection);
      return;
    }

    deleteGroup(deleteRequest.group);
  }

  function deleteGroup(group: CustomGroup) {
    const deletingGroupIds = collectGroupAndDescendantIds(customGroups, group.id);
    const deletingGroupNames = new Set(
      customGroups
        .filter((item) => deletingGroupIds.has(item.id))
        .map((item) => normalizeGroupName(item.name))
        .filter(Boolean),
    );
    setCustomGroups((groups) => groups.filter((item) => !deletingGroupIds.has(item.id)));
    connections.forEach((connection) => {
      const groupName = connectionGroups[connection.id];
      if (groupName && deletingGroupNames.has(groupName)) {
        void onMoveConnectionToGroup(connection, null);
      }
    });
    if (editingGroupId === group.id) {
      resetGroupForm();
    }
  }

  function resetGroupForm() {
    setEditingGroupId(null);
    setCreatingGroupParentId(null);
    setGroupDraft("");
    setGroupColorDraft(groupPalette[0]);
    setCreatingGroup(false);
  }
}

function TreeFolder({
  color,
  connections,
  expanded,
  folderDropTargetId,
  icon: Icon,
  label,
  draggingConnectionId,
  dropTargetId,
  onDuplicate,
  onEdit,
  onOpen,
  onSelect,
  onToggleFavorite,
  onCreateConnection,
  onCreateGroup,
  onConnect,
  onDeleteConnection,
  onConnectionDragEnd,
  onConnectionDragStart,
  onMouseConnectionDragStart,
  onDragLeave,
  onDragOver,
  onDropConnection,
  onEditGroup,
  onDeleteGroup,
  onToggle,
  selectedId,
  nestedContent,
}: {
  color: string;
  connections: ConnectionProfile[];
  expanded: boolean;
  folderDropTargetId?: DropTargetId;
  icon: LucideIcon;
  label: string;
  draggingConnectionId?: string | null;
  dropTargetId?: DropTargetId | null;
  onDuplicate: (connection: ConnectionProfile) => void;
  onEdit: (connection: ConnectionProfile) => void;
  onOpen: (connection: ConnectionProfile) => void;
  onSelect: (connection: ConnectionProfile) => void;
  onToggleFavorite: (connection: ConnectionProfile) => void | Promise<void>;
  onCreateConnection: () => void;
  onCreateGroup: () => void;
  onConnect: (connection: ConnectionProfile) => void;
  onDeleteConnection: (connection: ConnectionProfile) => void | Promise<void>;
  onConnectionDragEnd: () => void;
  onConnectionDragStart: (event: DragEvent<HTMLElement>, connection: ConnectionProfile) => void;
  onMouseConnectionDragStart: (
    event: ReactMouseEvent<HTMLElement>,
    connection: ConnectionProfile,
  ) => void;
  onDragLeave?: () => void;
  onDragOver?: (event: DragEvent<HTMLElement>) => void;
  onDropConnection?: (connectionId: string) => void;
  onEditGroup?: () => void;
  onDeleteGroup?: () => void;
  onToggle: () => void;
  selectedId: string | null;
  nestedContent?: ReactNode;
}) {
  const dropTarget = Boolean(folderDropTargetId && dropTargetId === folderDropTargetId);

  return (
    <div
      className={`tree-folder ${dropTarget ? "drop-target" : ""}`}
      data-drop-target-id={folderDropTargetId}
      onDragLeave={onDragLeave}
      onDragOver={onDragOver}
      onDrop={dropConnection}
    >
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>
          <div
            className="tree-folder-row"
            style={{ "--group-color": color } as CSSProperties}
          >
            <button
              className="tree-folder-main"
              type="button"
              onClick={onToggle}
              onDragLeave={onDragLeave}
              onDragOver={onDragOver}
              onDrop={dropConnection}
            >
              <Icon className="ui-icon group-folder-icon" aria-hidden="true" />
              <span>{label}</span>
              <span className="count">{connections.length.toString()}</span>
            </button>
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className="context-menu-content">
            <ContextMenu.Item className="context-menu-item" onSelect={onToggle}>
              <Folder className="ui-icon" aria-hidden="true" />
              <span>{expanded ? t("收起分组", "Collapse group") : t("展开分组", "Expand group")}</span>
            </ContextMenu.Item>
            <ContextMenu.Item className="context-menu-item" onSelect={onCreateConnection}>
              <Plus className="ui-icon" aria-hidden="true" />
              <span>{t("新建连接", "New connection")}</span>
            </ContextMenu.Item>
            <ContextMenu.Item className="context-menu-item" onSelect={onCreateGroup}>
              <FolderPlus className="ui-icon" aria-hidden="true" />
              <span>{t("新建分组", "New group")}</span>
            </ContextMenu.Item>
            {onEditGroup || onDeleteGroup ? (
              <ContextMenu.Separator className="context-menu-separator" />
            ) : null}
            {onEditGroup ? (
              <ContextMenu.Item className="context-menu-item" onSelect={onEditGroup}>
                <Pencil className="ui-icon" aria-hidden="true" />
                <span>{t("编辑分组", "Edit group")}</span>
              </ContextMenu.Item>
            ) : null}
            {onDeleteGroup ? (
              <ContextMenu.Item className="context-menu-item danger" onSelect={onDeleteGroup}>
                <Trash2 className="ui-icon" aria-hidden="true" />
                <span>{t("删除分组", "Delete group")}</span>
              </ContextMenu.Item>
            ) : null}
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>

      {expanded ? (
        <div className="tree-children">
          {nestedContent}
          {connections.map((connection) => (
            <ConnectionTreeLeaf
              connection={connection}
              key={connection.id}
              nested
              dragging={connection.id === draggingConnectionId}
              onDelete={onDeleteConnection}
              onDragEnd={onConnectionDragEnd}
              onDragStart={onConnectionDragStart}
              onMouseDragStart={onMouseConnectionDragStart}
              onConnect={onConnect}
              onDuplicate={onDuplicate}
              onEdit={onEdit}
              onOpen={onOpen}
              onSelect={onSelect}
              onToggleFavorite={onToggleFavorite}
              selected={connection.id === selectedId}
            />
          ))}
        </div>
      ) : null}
    </div>
  );

  function dropConnection(event: DragEvent<HTMLElement>) {
    if (!onDropConnection) {
      return;
    }

    event.preventDefault();
    const connectionId = getDraggedConnectionId(event) || draggingConnectionId;

    if (!connectionId) {
      onConnectionDragEnd();
      return;
    }

    onDropConnection(connectionId);
  }
}

const ConnectionTreeLeaf = memo(ConnectionTreeLeafComponent);

function ConnectionTreeLeafComponent({
  connection,
  dragging = false,
  nested = false,
  onDelete,
  onDragEnd,
  onDragStart,
  onMouseDragStart,
  onConnect,
  onDuplicate,
  onEdit,
  onOpen,
  onSelect,
  onToggleFavorite,
  selected,
}: {
  connection: ConnectionProfile;
  dragging?: boolean;
  nested?: boolean;
  onDelete: (connection: ConnectionProfile) => void | Promise<void>;
  onDragEnd: () => void;
  onDragStart: (event: DragEvent<HTMLElement>, connection: ConnectionProfile) => void;
  onMouseDragStart: (
    event: ReactMouseEvent<HTMLElement>,
    connection: ConnectionProfile,
  ) => void;
  onConnect: (connection: ConnectionProfile) => void;
  onDuplicate: (connection: ConnectionProfile) => void;
  onEdit: (connection: ConnectionProfile) => void;
  onOpen: (connection: ConnectionProfile) => void;
  onSelect: (connection: ConnectionProfile) => void;
  onToggleFavorite: (connection: ConnectionProfile) => void | Promise<void>;
  selected: boolean;
}) {
  useLanguage();
  const favoriteLabel = connection.is_favorite ? t("取消收藏", "Remove from favorites") : t("加入收藏", "Add to favorites");

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div className={`tree-connection-row ${nested ? "nested" : ""} ${selected ? "active" : ""} ${dragging ? "dragging" : ""}`}>
          <button
            className="tree-connection-main"
            type="button"
            onClick={() => onSelect(connection)}
            onDoubleClick={() => onConnect(connection)}
            onDragEnd={onDragEnd}
            onDragStart={(event) => onDragStart(event, connection)}
            onMouseDown={(event) => onMouseDragStart(event, connection)}
          >
            <ConnectionSystemLogo connection={connection} compact decorative />
            <span>
              <strong>{connection.name}</strong>
              <small>{formatAddress(connection)}</small>
            </span>
          </button>
          <Tooltip label={favoriteLabel}>
            <button
              className={`tree-connection-favorite ${connection.is_favorite ? "active" : ""}`}
              type="button"
              aria-label={`${favoriteLabel} ${connection.name}`}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                void onToggleFavorite(connection);
              }}
            >
              <Star className="ui-icon" aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="context-menu-content">
          <ContextMenu.Item className="context-menu-item" onSelect={() => onOpen(connection)}>
            <Play className="ui-icon" aria-hidden="true" />
            <span>
              {connection.protocol === "rdp"
                ? t("打开 RDP", "Open RDP")
                : connection.protocol === "uulan" ? t("打开 UULAN", "Open UULAN")
                : connection.protocol === "vnc"
                  ? t("打开 VNC", "Open VNC")
                  : connection.protocol === "telnet"
                    ? t("打开 Telnet", "Open Telnet")
                    : connection.protocol === "serial"
                      ? t("打开串口", "Open serial port")
                      : t("打开终端", "Open terminal")}
            </span>
          </ContextMenu.Item>
          <ContextMenu.Item className="context-menu-item" onSelect={() => onEdit(connection)}>
            <Pencil className="ui-icon" aria-hidden="true" />
            <span>{t("编辑连接", "Edit connection")}</span>
          </ContextMenu.Item>
          <ContextMenu.Item className="context-menu-item" onSelect={() => onDuplicate(connection)}>
            <Copy className="ui-icon" aria-hidden="true" />
            <span>{t("复制连接", "Duplicate connection")}</span>
          </ContextMenu.Item>
          <ContextMenu.Item className="context-menu-item" onSelect={() => void onToggleFavorite(connection)}>
            <Star className="ui-icon" aria-hidden="true" />
            <span>{favoriteLabel}</span>
          </ContextMenu.Item>
          <ContextMenu.Separator className="context-menu-separator" />
          <ContextMenu.Item className="context-menu-item danger" onSelect={requestDelete}>
            <Trash2 className="ui-icon" aria-hidden="true" />
            <span>{t("删除连接", "Delete connection")}</span>
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );

  function requestDelete() {
    void onDelete(connection);
  }
}

function formatAddress(connection: ConnectionProfile) {
  if (connection.protocol === "rdp") {
    return `RDP · ${connection.username}@${connection.host}:${connection.port.toString()}`;
  }
  if (connection.protocol === "uulan") return `UULAN · ${connection.host}:${connection.port}`;
  if (connection.protocol === "vnc") {
    return `VNC · ${connection.username}@${connection.host}:${connection.port.toString()}`;
  }
  if (connection.protocol === "telnet") {
    return `Telnet · ${connection.host}:${connection.port.toString()}`;
  }
  if (connection.protocol === "serial") {
    return t("串口 · {0}", "Serial · {0}", connection.serial?.port_name || connection.host);
  }
  return `${connection.username}@${connection.host}:${connection.port.toString()}`;
}

function deleteRequestTitle(request: DeleteRequest | null) {
  if (!request) {
    return t("确认删除", "Confirm deletion");
  }

  return request.type === "group" ? t("删除分组", "Delete group") : t("删除连接", "Delete connection");
}

function deleteRequestDescription(request: DeleteRequest | null) {
  if (!request) {
    return "";
  }

  if (request.type === "group") {
    return t("确认删除分组“{0}”吗？分组内的连接会回到未分组。", "Delete “{0}”? Its connections will move to Ungrouped.", request.group.name);
  }

  return t("确认删除连接“{0}”吗？这个操作无法撤销。", "Delete “{0}”? This cannot be undone.", request.connection.name);
}

function buildCatalog(connections: ConnectionProfile[], recentConnectionLimit: number) {
  const sorted = [...connections].sort(sortConnectionsByRecent);
  const recent = sorted
    .filter((connection) => connectionTimestampOf(connection.last_connected_at) > 0)
    .sort(sortConnectionsByRecent)
    .slice(0, recentConnectionLimit);

  return {
    favorites: sorted.filter((connection) => connection.is_favorite),
    recent,
  } satisfies Record<SystemFolderId, ConnectionProfile[]>;
}

function collectGroupAndDescendantIds(groups: CustomGroup[], groupId: string) {
  const deletingGroupIds = new Set<string>([groupId]);
  let changed = true;

  while (changed) {
    changed = false;
    groups.forEach((group) => {
      if (group.parentId && deletingGroupIds.has(group.parentId) && !deletingGroupIds.has(group.id)) {
        deletingGroupIds.add(group.id);
        changed = true;
      }
    });
  }

  return deletingGroupIds;
}

function getDraggedConnectionId(event: DragEvent<HTMLElement>) {
  return (
    event.dataTransfer.getData(connectionDragDataType) ||
    event.dataTransfer.getData("text/plain")
  );
}

function isConnectionDrag(event: DragEvent<HTMLElement>) {
  return Array.from(event.dataTransfer.types).some(
    (type) => type.toLowerCase() === connectionDragDataType || type.toLowerCase() === "text/plain",
  );
}

function mouseDragDistance(drag: MouseDragState, event: MouseEvent) {
  return Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
}

function getDropTargetFromPoint(x: number, y: number): DropTargetId | null {
  const target = document
    .elementFromPoint(x, y)
    ?.closest<HTMLElement>("[data-drop-target-id]");
  const targetId = target?.dataset.dropTargetId;

  if (targetId === "root" || targetId?.startsWith("group-")) {
    return targetId as DropTargetId;
  }

  return null;
}

function readStoredGroups() {
  if (typeof window === "undefined") {
    return [];
  }

  try {
    const raw = window.localStorage.getItem(customGroupStorageKey);
    const parsed: unknown = raw ? JSON.parse(raw) : [];

    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .filter(isStoredGroup)
      .map((group) => ({
        color: group.color,
        id: group.id,
        name: group.name,
        parentId: typeof group.parentId === "string" ? group.parentId : null,
      }));
  } catch {
    return [];
  }
}

function readStoredExpandedFolders(): Record<FolderId, boolean> {
  const defaults = {
    favorites: true,
    recent: true,
  } as Record<FolderId, boolean>;

  if (typeof window === "undefined") {
    return defaults;
  }

  try {
    const raw = window.localStorage.getItem(expandedFolderStorageKey);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!isRecord(parsed)) {
      return defaults;
    }

    return Object.entries(parsed).reduce<Record<FolderId, boolean>>((folders, [id, expanded]) => {
      if (isFolderId(id) && typeof expanded === "boolean") {
        folders[id] = expanded;
      }
      return folders;
    }, { ...defaults });
  } catch {
    return defaults;
  }
}

function writeStoredExpandedFolders(folders: Record<FolderId, boolean>) {
  try {
    const serializable = Object.fromEntries(
      Object.entries(folders).filter(
        ([id, expanded]) => isFolderId(id) && typeof expanded === "boolean",
      ),
    );
    window.localStorage.setItem(expandedFolderStorageKey, JSON.stringify(serializable));
  } catch {
    // localStorage can be unavailable in restricted preview contexts.
  }
}

function isFolderId(value: string): value is FolderId {
  return value === "favorites" || value === "recent" || value.startsWith("group-");
}

function isStoredGroup(value: unknown): value is CustomGroup {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const group = value as Partial<CustomGroup>;
  return Boolean(group.id && group.name && group.color);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function writeStoredGroups(groups: CustomGroup[]) {
  try {
    window.localStorage.setItem(customGroupStorageKey, JSON.stringify(groups));
  } catch {
    // localStorage can be unavailable in restricted preview contexts.
  }
}

function buildConnectionGroupAssignments(
  connections: ConnectionProfile[],
  groups: CustomGroup[],
) {
  const groupById = new Map(groups.map((group) => [group.id, group]));
  const groupNames = new Set(
    groups
      .map((group) => normalizeGroupName(group.name))
      .filter(Boolean),
  );

  return Object.fromEntries(
    connections
      .map((connection) => {
        const groupName = resolveConnectionGroupName(
          connection.group,
          groupById,
          groupNames,
        );
        return [connection.id, groupName] as const;
      })
      .filter(([, group]) => Boolean(group)),
  );
}

function mergeProfileGroups(groups: CustomGroup[], connections: ConnectionProfile[]) {
  const existingIds = new Set(groups.map((group) => group.id));
  const existingNames = new Set(groups.map((group) => normalizeGroupName(group.name)));
  const nextGroups = [...groups];

  connections.forEach((connection) => {
    const name = normalizeGroupName(connection.group);
    if (!name || existingNames.has(name) || existingIds.has(name)) {
      return;
    }
    const id = uniqueGroupId(name, existingIds);
    nextGroups.push({
      color: groupPalette[nextGroups.length % groupPalette.length],
      id,
      name,
      parentId: null,
    });
    existingIds.add(id);
    existingNames.add(name);
  });

  return nextGroups.length === groups.length ? groups : nextGroups;
}

function resolveConnectionGroupName(
  value: string | null | undefined,
  groupById: Map<string, CustomGroup>,
  groupNames: Set<string>,
) {
  const groupName = normalizeGroupName(value);
  if (!groupName || groupNames.has(groupName)) {
    return groupName;
  }

  return normalizeGroupName(groupById.get(groupName)?.name) || groupName;
}

function uniqueGroupId(name: string, existingIds: Set<string>) {
  if (!existingIds.has(name)) {
    return name;
  }

  let index = 1;
  let nextId = `${name}-${index.toString()}`;
  while (existingIds.has(nextId)) {
    index += 1;
    nextId = `${name}-${index.toString()}`;
  }
  return nextId;
}

function normalizeGroupName(value: string | null | undefined) {
  return value?.trim() || "";
}
