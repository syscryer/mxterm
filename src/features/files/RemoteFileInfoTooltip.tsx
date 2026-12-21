import { t } from "../../shared/i18n/language";
import type { RefObject } from "react";

import { AnchoredSurfacePortal } from "../../shared/ui/AnchoredSurfacePortal";
import { formatFileSize } from "./remoteFileTransferUtils";
import {
  formatRemoteFileIdentity,
  formatRemoteFileTimestamp,
  remoteFileKindLabel,
  shouldShowRemoteFileSize,
} from "./remoteFileMetadataPresentation";
import type { RemoteFileEntry, RemoteFileEntryMetadata } from "./remoteFileTypes";
import { RemoteFileIcon } from "./RemoteFileIcon";

export type RemoteFileInfoState =
  | { status: "loading" }
  | { error: string; status: "error" }
  | { metadata: RemoteFileEntryMetadata; status: "ready" };

interface RemoteFileInfoTooltipProps {
  anchorRef: RefObject<HTMLElement | null>;
  entry: RemoteFileEntry | null;
  id: string;
  open: boolean;
  state: RemoteFileInfoState | null;
  onOpenChange: (open: boolean) => void;
}

export function RemoteFileInfoTooltip({
  anchorRef,
  entry,
  id,
  open,
  state,
  onOpenChange,
}: RemoteFileInfoTooltipProps) {
  if (!entry) {
    return null;
  }

  const metadata = state?.status === "ready" ? state.metadata : null;
  const kind = metadata?.type || entry.type;

  return (
    <AnchoredSurfacePortal
      align="start"
      anchorRef={anchorRef}
      className="ui-tooltip remote-file-info-tooltip"
      consumeEscape
      desiredHeight={292}
      id={id}
      minHeight={168}
      open={open}
      role="tooltip"
      side="left"
      width={318}
      onOpenChange={onOpenChange}
    >
      <header className="remote-file-info-head">
        <RemoteFileIcon entry={entry} expanded={false} />
        <strong>{entry.name}</strong>
      </header>
      <dl className="remote-file-info-list">
        <RemoteFileInfoRow label={t("类型", "Type")} value={remoteFileKindLabel(kind)} />
        {metadata && shouldShowRemoteFileSize(kind) ? (
          <RemoteFileInfoRow label={t("大小", "Size")} value={formatFileSize(metadata.size)} />
        ) : null}
        {metadata ? (
          <>
            <RemoteFileInfoRow
              label={t("用户", "User")}
              value={formatRemoteFileIdentity(metadata.owner, metadata.uid, "UID")}
            />
            <RemoteFileInfoRow
              label={t("用户组", "Group")}
              value={formatRemoteFileIdentity(metadata.group, metadata.gid, "GID")}
            />
            <RemoteFileInfoRow label={t("权限", "Permissions")} value={metadata.mode || t("未知", "Unknown")} />
            <RemoteFileInfoRow
              label={t("修改时间", "Modified")}
              value={formatRemoteFileTimestamp(metadata.mtime, t("未知", "Unknown"))}
            />
            <RemoteFileInfoRow
              label={t("创建时间", "Created")}
              value={formatRemoteFileTimestamp(metadata.birthtime, t("系统不支持", "Unsupported"))}
            />
          </>
        ) : null}
        <RemoteFileInfoRow label={t("路径", "Path")} value={entry.path} wrap />
      </dl>
      {state?.status === "loading" ? (
        <p className="remote-file-info-status" aria-live="polite">{t("正在读取属性...", "Reading properties…")}</p>
      ) : state?.status === "error" ? (
        <p className="remote-file-info-status is-error" aria-live="polite">{state.error}</p>
      ) : null}
    </AnchoredSurfacePortal>
  );
}

function RemoteFileInfoRow({ label, value, wrap = false }: { label: string; value: string; wrap?: boolean }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={wrap ? "is-path" : undefined}>{value}</dd>
    </div>
  );
}
