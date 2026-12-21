import { t } from "../../shared/i18n/language";
import { useLanguage } from "../../shared/i18n/useLanguage";
import { memo, useState } from "react";
import {
  Archive,
  ChevronDown,
  Clipboard,
  ExternalLink,
  FileText,
  Folder,
  FolderOpen,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { Tooltip } from "../../shared/ui/Tooltip";
import {
  clearFinishedTransfers,
  useRemoteFileTransferStore,
} from "./remoteFileTransferStore";
import type { RemoteFileTransferItem } from "./remoteFileTransferTypes";
import {
  clampTransferProgress,
  formatTransferDetailTime,
  transferDirectionLabel,
  transferDisplayStatusLabel,
  transferStageLabel,
  transferFileTypeClass,
  transferFileTypeLabel,
  transferInlineErrorText,
  transferItemSizeText,
  transferKindLabel,
  transferSourcePath,
  transferTargetPath,
} from "./remoteFileTransferUtils";

interface RemoteFileTransferPanelProps {
  onCancel: (transferId: string) => void;
  onCopyPath: (path: string) => void;
  onRemove: (transferId: string) => void;
  onRetry: (transferId: string) => void;
  onOpenLocalPath: (path: string) => void;
  onRevealLocalPath: (path: string) => void;
}

export function RemoteFileTransferPanel(props: RemoteFileTransferPanelProps) {
  const transfers = useRemoteFileTransferStore((state) => state.items);
  const [expanded, setExpanded] = useState(false);
  const runningCount = transfers.filter((item) => item.status === "running").length;
  const queuedCount = transfers.filter((item) => item.status === "queued").length;
  const errorCount = transfers.filter((item) => item.status === "error").length;
  const finishedCount = transfers.filter((item) =>
    ["success", "skipped", "canceled"].includes(item.status),
  ).length;
  const summaryTransfer =
    transfers.find((item) => ["running", "queued"].includes(item.status)) ||
    transfers.find((item) => item.status === "error") ||
    transfers[0] ||
    null;
  const summaryProgress = summaryTransfer ? clampTransferProgress(summaryTransfer.progress) : 0;
  const summaryProgressText = summaryTransfer
    ? `${Math.round(summaryProgress).toString()}%`
    : t("空闲", "Idle");
  const summaryProgressScale = summaryProgress / 100;

  return (
    <section className={`transfer-panel ${expanded ? "open" : ""}`} aria-label={t("文件传输", "File transfers")}>
      <header className="transfer-panel-bar">
        <div className="transfer-panel-summary transfer-progress-summary">
          <strong>{t("传输", "Transfers")}</strong>
          {runningCount > 0 ? <span className="transfer-chip running">{runningCount.toString()} {t("进行中", "Active")}</span> : null}
          {queuedCount > 0 ? <span className="transfer-chip">{queuedCount.toString()} {t("排队", "Queued")}</span> : null}
          {errorCount > 0 ? <span className="transfer-chip error">{errorCount.toString()} {t("失败", "Failed")}</span> : null}
          {transfers.length === 0 ? <span className="transfer-chip">{t("无任务", "No tasks")}</span> : null}
        </div>
        <div className="transfer-progress-mini" aria-hidden="true">
          <span style={{ transform: `scaleX(${summaryProgressScale.toString()})` }} />
        </div>
        <span className="transfer-panel-percent">{summaryProgressText}</span>
        <button
          className="transfer-panel-toggle"
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? t("收起", "Collapse") : t("展开", "Expand")}
          <ChevronDown className="ui-icon" aria-hidden="true" />
        </button>
      </header>

      <div className="transfer-drawer">
        <div className="transfer-drawer-head">
          <strong>{t("传输队列", "Transfer queue")}</strong>
          <button type="button" disabled={finishedCount === 0} onClick={clearFinishedTransfers}>
            {t("清理完成项", "Clear completed")}
          </button>
        </div>

        <div className="transfer-list">
          {transfers.length === 0 ? (
            <p className="file-panel-empty">{t("上传和下载任务会显示在这里。", "Uploads and downloads will appear here.")}</p>
          ) : (
            transfers.map((item) => (
              <RemoteFileTransferRow
                item={item}
                key={item.id}
                onCancel={props.onCancel}
                onCopyPath={props.onCopyPath}
                onOpenLocalPath={props.onOpenLocalPath}
                onRemove={props.onRemove}
                onRetry={props.onRetry}
                onRevealLocalPath={props.onRevealLocalPath}
              />
            ))
          )}
        </div>
      </div>
    </section>
  );
}

const RemoteFileTransferRow = memo(function RemoteFileTransferRow({
  item,
  onCancel,
  onCopyPath,
  onRemove,
  onRetry,
  onOpenLocalPath,
  onRevealLocalPath,
}: RemoteFileTransferPanelProps & { item: RemoteFileTransferItem }) {
  useLanguage();
  const progressValue = clampTransferProgress(item.progress);
  const progressLabel = `${Math.round(progressValue).toString()}%`;
  const progressScale = progressValue / 100;
  const canRemove = item.status !== "queued" && item.status !== "running";
  const typeLabel = transferFileTypeLabel(item);
  const sizeText = transferItemSizeText(item);
  const statusText = transferDisplayStatusLabel(item);
  const fileTypeClass = transferFileTypeClass(item);
  const detailText = [
    t("状态：{0}", "Status: {0}", statusText),
    t("阶段：{0}", "Stage: {0}", transferStageLabel(item.stage)),
    t("方向：{0}", "Direction: {0}", transferDirectionLabel(item.direction)),
    t("类型：{0}", "Type: {0}", transferKindLabel(item.kind)),
    t("进度：{0}", "Progress: {0}", progressLabel),
    t("大小：{0}", "Size: {0}", sizeText),
    item.speedText ? t("速度：{0}", "Speed: {0}", item.speedText) : null,
    t("创建时间：{0}", "Created: {0}", formatTransferDetailTime(item.createdAt)),
    item.error ? t("错误：{0}", "Error: {0}", item.error) : null,
    t("来源：{0}", "From: {0}", transferSourcePath(item)),
    t("目标：{0}", "To: {0}", transferTargetPath(item)),
  ].filter(Boolean).join("\n");

  return (
    <article className={`transfer-item ${item.status}`}>
      <Tooltip label={detailText}>
        <div className={`transfer-type-icon ${fileTypeClass}`}>
          {item.kind === "directory" ? (
            <Folder className="ui-icon" aria-hidden="true" />
          ) : fileTypeClass === "archive" ? (
            <Archive className="ui-icon" aria-hidden="true" />
          ) : (
            <FileText className="ui-icon" aria-hidden="true" />
          )}
          {typeLabel ? <span>{typeLabel}</span> : null}
        </div>
      </Tooltip>

      <div className="transfer-item-main">
        <div className="transfer-item-title">
          <strong title={item.name}>{item.name}</strong>
        </div>
        <div className="transfer-item-meta">
          <span className="transfer-tag direction">
            {item.direction === "upload" ? t("上传", "Upload") : t("下载", "Download")}
          </span>
          <span className={`transfer-status-dot ${item.status}`} aria-hidden="true" />
          <span className="transfer-size-text" title={sizeText}>
            {sizeText}
          </span>
          {item.speedText ? <span className="transfer-speed-text">{item.speedText}</span> : null}
        </div>
        {item.status === "error" && item.error ? (
          <p className="transfer-item-error" title={item.error}>
            {transferInlineErrorText(item.error)}
          </p>
        ) : null}
      </div>

      <div className="transfer-item-actions">
        <Tooltip label={t("复制路径", "Copy path")}>
          <button
            type="button"
            aria-label={t("复制 {0} 路径", "Copy {0} path", item.name)}
            onClick={() => onCopyPath(item.localPath || item.remotePath)}
          >
            <Clipboard className="ui-icon" aria-hidden="true" />
          </button>
        </Tooltip>
        {item.localPath && item.kind !== "directory" ? (
          <Tooltip label={t("打开", "Open")}>
            <button
              type="button"
              aria-label={t("打开 {0}", "Open {0}", item.name)}
              onClick={() => onOpenLocalPath(item.localPath || "")}
            >
              <ExternalLink className="ui-icon" aria-hidden="true" />
            </button>
          </Tooltip>
        ) : null}
        {item.localPath ? (
          <Tooltip label={t("定位", "Locate")}>
            <button
              type="button"
              aria-label={t("定位 {0}", "Locate {0}", item.name)}
              onClick={() => onRevealLocalPath(item.localPath || "")}
            >
              <FolderOpen className="ui-icon" aria-hidden="true" />
            </button>
          </Tooltip>
        ) : null}
        {item.status === "error" && item.retry ? (
          <Tooltip label={t("重试", "Retry")}>
            <button type="button" aria-label={t("重试 {0}", "Retry {0}", item.name)} onClick={() => onRetry(item.id)}>
              <RefreshCw className="ui-icon" aria-hidden="true" />
            </button>
          </Tooltip>
        ) : null}
        {item.status === "queued" || item.status === "running" ? (
          <Tooltip label={t("取消", "Cancel")}>
            <button type="button" aria-label={t("取消 {0}", "Cancel {0}", item.name)} onClick={() => onCancel(item.id)}>
              <X className="ui-icon" aria-hidden="true" />
            </button>
          </Tooltip>
        ) : null}
        {canRemove ? (
          <Tooltip label={t("移除任务", "Remove task")}>
            <button
              type="button"
              aria-label={t("删除任务 {0}", "Delete task {0}", item.name)}
              onClick={() => onRemove(item.id)}
            >
              <Trash2 className="ui-icon" aria-hidden="true" />
            </button>
          </Tooltip>
        ) : null}
      </div>

      <div className="transfer-progress-line">
        <div
          className={`transfer-progress ${item.progressIndeterminate ? "indeterminate" : ""}`}
          role="progressbar"
          aria-label={`${item.name} ${transferStageLabel(item.stage)}`}
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={Math.round(progressValue)}
        >
          <span style={{ transform: `scaleX(${progressScale.toString()})` }} />
        </div>
        <span className="transfer-progress-text">{progressLabel}</span>
        <span className="transfer-progress-status">{statusText}</span>
      </div>
    </article>
  );
});
