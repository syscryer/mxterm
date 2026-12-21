import { t } from "../../shared/i18n/language";
import { ChevronRight, FileText, Undo2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import { usePanelVisible } from "../../shared/ui/panelVisibility";
import { splitActivityPath } from "./aiFileActivity";
import type { AiFileChangeSummary } from "./aiTypes";

interface Props {
  summary: AiFileChangeSummary;
  disabled: boolean;
  onUndo: (summary: AiFileChangeSummary) => Promise<string | null>;
}

export function AiFileChangesSummary({ summary, disabled, onUndo }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listId = useId();
  const visible = usePanelVisible();
  useEffect(() => { if (!visible) setConfirmOpen(false); }, [visible]);
  if (!summary.files.length) return null;

  async function undo() {
    setBusy(true);
    setError(null);
    try {
      setError(await onUndo(summary));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="ai-file-changes" aria-label={t("本轮文件修改", "File changes this turn")}>
      <div className="ai-file-changes-header">
        <button className="ai-file-changes-disclosure" type="button" aria-expanded={expanded}
          aria-controls={listId} onClick={() => setExpanded(!expanded)}>
          <ChevronRight className="ui-icon" aria-hidden="true" />
          <span>{summary.status === "reverted"
            ? t("{0} 个文件已撤销", "Files reverted: {0}", summary.files.length)
            : t("{0} 个文件已更改", "Files changed: {0}", summary.files.length)}</span>
          <span className="ai-file-counts">
            {summary.added_lines > 0 && <span className="ai-file-added">+{summary.added_lines}</span>}
            {summary.removed_lines > 0 && <span className="ai-file-removed">−{summary.removed_lines}</span>}
          </span>
        </button>
        {summary.status === "partial" && <span className="ai-file-changes-status">{t("部分已撤销", "Partially undone")}</span>}
        {summary.remaining_changes > 0 && <button className="ai-file-changes-undo" type="button"
          disabled={disabled || busy} onClick={() => setConfirmOpen(true)}
          title={disabled ? t("当前 Agent 结束或停止后可撤销", "Undo after the agent finishes or stops") : t("撤销本轮文件修改", "Undo changes from this turn")}>
          <Undo2 className="ui-icon" aria-hidden="true" /><span>{busy ? t("撤销中…", "Undoing…") : t("撤销", "Undo")}</span>
        </button>}
      </div>
      <div id={listId} hidden={!expanded}>
        <ul className="ai-file-changes-list">
          {summary.files.map((file) => {
            const { filename, directory } = splitActivityPath(file.path);
            return <li key={`${file.target}:${file.path}`} title={`${file.target === "ssh" ? "SSH" : t("本机", "Local")}：${file.path}`}>
              <FileText className="ui-icon" aria-hidden="true" />
              <span className="ai-file-name">{filename}</span>
              <span className="ai-file-directory">{directory}</span>
              <span className="ai-file-changes-target">{file.target === "ssh" ? "SSH" : t("本机", "Local")}</span>
              <span className="ai-file-counts">
                {file.added_lines > 0 && <span className="ai-file-added">+{file.added_lines}</span>}
                {file.removed_lines > 0 && <span className="ai-file-removed">−{file.removed_lines}</span>}
              </span>
            </li>;
          })}
        </ul>
      </div>
      {error && <p className="ai-file-changes-error" role="alert">{error}</p>}
      <ConfirmDialog open={visible && confirmOpen} onOpenChange={setConfirmOpen} title={t("撤销本轮文件修改？", "Undo file changes from this turn?")}
        description={t("将恢复这 {0} 个文件在本轮修改前的内容，对话记录会保留。如果文件后来发生变化，将停止撤销并提示冲突。", "Restore {0} files to their previous contents and keep the chat. If files changed later, undo will stop and report a conflict.", summary.files.length)}
        confirmLabel={t("撤销修改", "Undo changes")} onConfirm={undo} />
    </section>
  );
}
