import { t } from "../../shared/i18n/language";
import { Check, ListPlus, Pencil, Send, Trash2, X, Zap } from "lucide-react";
import { useState } from "react";
import { Tooltip } from "../../shared/ui/Tooltip";
import type { AiQueuedMessage } from "./aiAssistantScopeStore";
import { canEditAiQueuedMessage } from "./aiMessageQueue";

interface AiQueuedMessagesProps {
  items: AiQueuedMessage[];
  running: boolean;
  canInsert: boolean;
  onSend: (id: string) => void;
  onDelete: (id: string) => void;
  onEdit: (id: string, content: string) => void;
}

export function AiQueuedMessages({ items, running, canInsert, onSend, onDelete, onEdit }: AiQueuedMessagesProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  if (!items.length) return null;
  return (
    <section className="ai-message-queue" aria-label={t("待发送消息", "Queued messages")}>
      <div className="ai-message-queue-heading" role="status">
        <ListPlus className="ui-icon" aria-hidden="true" />
        <span>{items.length} {t("条待发送", " queued")}{running && items.every((item) => !item.immediate && item.status !== "accepted" && item.status !== "sending") ? t(" · 本轮结束后发送", " · After this turn") : ""}</span>
      </div>
      <div className="ai-message-queue-list">
        {items.map((item) => {
          const busy = item.status === "sending" || item.status === "accepted";
          const canEdit = canEditAiQueuedMessage(item);
          const editing = editingId === item.id;
          return (
            <article className="ai-message-queue-item" key={item.id}>
              <div className="ai-message-queue-body">
                {editing ? (
                  <textarea
                    className="ai-message-queue-editor"
                    aria-label={t("编辑待发送消息", "Edit queued message")}
                    value={draft}
                    autoFocus
                    onChange={(event) => setDraft(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") { event.stopPropagation(); setEditingId(null); }
                      if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                        event.preventDefault(); event.stopPropagation();
                        if (canEdit && (draft.trim() || item.contexts.length)) { onEdit(item.id, draft.trim()); setEditingId(null); }
                      }
                    }}
                  />
                ) : <p title={item.content}>{item.content || t("附件消息", "Attachment")}</p>}
                {item.contexts.length > 0 ? <small title={item.contexts.map((block) => block.title).join("、")}>{item.contexts.length} {t("个附件 / 上下文", " attachments / context items")}</small> : null}
                {busy || item.immediate ? <small role="status">{item.status === "sending" ? item.insertionStreamId && !running ? t("确认插入结果…", "Checking send status…") : t("发送中…", "Sending…") : t("正在接管当前执行…", "Taking over the current run…")}</small> : null}
                {item.error ? <small className="ai-message-queue-error" role="alert">{item.error}</small> : null}
              </div>
              <div className="ai-message-queue-actions">
                {editing ? (
                  <>
                    <Tooltip label={t("保存修改（Ctrl / Cmd + Enter）", "Save changes (Ctrl / Cmd + Enter)")}>
                      <button className="ai-mini-button" type="button" aria-label={t("保存队列消息", "Save queued message")} disabled={!canEdit || !draft.trim() && !item.contexts.length} onClick={() => { onEdit(item.id, draft.trim()); setEditingId(null); }}>
                        <Check className="ui-icon" aria-hidden="true" />
                      </button>
                    </Tooltip>
                    <Tooltip label={t("取消编辑", "Cancel editing")}>
                      <button className="ai-mini-button" type="button" aria-label={t("取消编辑", "Cancel editing")} onClick={() => setEditingId(null)}><X className="ui-icon" aria-hidden="true" /></button>
                    </Tooltip>
                  </>
                ) : (
                  <>
                    <Tooltip label={running ? canInsert ? t("取消当前执行并立即插入", "Stop the current run and send now") : t("本轮结束后发送", "Send after this turn") : item.insertionStreamId ? t("确认插入结果并重试", "Check send status and retry") : t("发送此消息", "Send this message")}>
                      <button className="ai-mini-button ai-message-queue-send" type="button" aria-label={running ? t("立即插入", "Send now") : t("发送队列消息", "Send queued message")} disabled={busy || !canInsert} onClick={() => onSend(item.id)}>
                        {running ? <Zap className="ui-icon" aria-hidden="true" /> : <Send className="ui-icon" aria-hidden="true" />}<span>{item.status === "failed" ? t("重试", "Retry") : running ? t("立即", "Now") : t("发送", "Send")}</span>
                      </button>
                    </Tooltip>
                    <Tooltip label={t("编辑", "Edit")}>
                      <button className="ai-mini-button" type="button" aria-label={t("编辑队列消息", "Edit queued message")} disabled={!canEdit} onClick={() => { setDraft(item.content); setEditingId(item.id); }}><Pencil className="ui-icon" aria-hidden="true" /></button>
                    </Tooltip>
                    <Tooltip label={t("删除", "Delete")}>
                      <button className="ai-mini-button" type="button" aria-label={t("删除队列消息", "Delete queued message")} disabled={!canEdit} onClick={() => onDelete(item.id)}><Trash2 className="ui-icon" aria-hidden="true" /></button>
                    </Tooltip>
                  </>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
