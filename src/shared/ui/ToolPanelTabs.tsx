import { t } from "../i18n/language";
import { Activity, Bot, Folder, ListTree, PanelRightClose, Wrench } from "lucide-react";
import { Tooltip } from "./Tooltip";

export type ToolPanelTool = "files" | "monitor" | "commands" | "tools" | "ai";
export const defaultToolPanelTools: ToolPanelTool[] = ["files", "monitor", "commands", "tools", "ai"];

export function ToolPanelTabs({
  activeTool,
  availableTools,
  onToolChange,
  onToggleRightPane,
}: {
  activeTool: ToolPanelTool;
  availableTools: ToolPanelTool[];
  onToolChange?: (tool: ToolPanelTool) => void;
  onToggleRightPane?: () => void;
}) {
  return (
    <nav className="tool-tabs" aria-label={t("工具标签", "Tool tabs")}>
      {availableTools.includes("files") ? (
        <button className={activeTool === "files" ? "active" : ""} type="button" onClick={() => onToolChange?.("files")}>
          <Folder className="ui-icon" aria-hidden="true" />
          {t("文件", "File")}
        </button>
      ) : null}
      {availableTools.includes("monitor") ? (
        <button className={activeTool === "monitor" ? "active" : ""} type="button" onClick={() => onToolChange?.("monitor")}>
          <Activity className="ui-icon" aria-hidden="true" />
          {t("监控", "Monitor")}
        </button>
      ) : null}
      {availableTools.includes("commands") ? (
        <button className={activeTool === "commands" ? "active" : ""} type="button" onClick={() => onToolChange?.("commands")}>
          <ListTree className="ui-icon" aria-hidden="true" />
          {t("命令", "Commands")}
        </button>
      ) : null}
      {availableTools.includes("tools") ? (
        <button className={activeTool === "tools" ? "active" : ""} type="button" onClick={() => onToolChange?.("tools")}>
          <Wrench className="ui-icon" aria-hidden="true" />
          {t("工具", "Tools")}
        </button>
      ) : null}
      {availableTools.includes("ai") ? (
        <button className={activeTool === "ai" ? "active" : ""} type="button" onClick={() => onToolChange?.("ai")}>
          <Bot className="ui-icon" aria-hidden="true" />
          AI
        </button>
      ) : null}
      {onToggleRightPane ? (
        <Tooltip label={t("收起右侧面板", "Hide right panel")}>
          <button
            className="right-collapse-button"
            type="button"
            aria-label={t("收起右侧面板", "Hide right panel")}
            aria-expanded
            onClick={onToggleRightPane}
          >
            <PanelRightClose className="ui-icon" aria-hidden="true" />
          </button>
        </Tooltip>
      ) : null}
    </nav>
  );
}
