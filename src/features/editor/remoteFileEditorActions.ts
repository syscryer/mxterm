import { t } from "../../shared/i18n/language.ts";
import type { RemoteFileMetadata, RemoteFileReadResult, RemoteFileWriteInput } from "../files/remoteFileTypes";
import { RemoteFileDocument } from "./remoteFileDocument.ts";
import type { RemoteFileEditorTab } from "./remoteFileEditorTypes";

interface EditorActions {
  tabs: RemoteFileEditorTab[];
  setTabs: (update: (tabs: RemoteFileEditorTab[]) => RemoteFileEditorTab[]) => void;
  read: (tab: RemoteFileEditorTab) => Promise<RemoteFileReadResult>;
  write: (input: RemoteFileWriteInput, metadata: RemoteFileMetadata) => Promise<RemoteFileMetadata>;
  onSaved: (tab: RemoteFileEditorTab) => void;
  onConflict: (metadata: RemoteFileMetadata) => void;
  formatError: (error: unknown) => string;
}

export function createRemoteFileEditorActions({
  tabs, setTabs, read, write, onSaved, onConflict, formatError,
}: EditorActions) {
  // A reopened path gets a fresh document. Never apply a late response by path.
  function update(document: RemoteFileDocument, patch: Partial<RemoteFileEditorTab>) {
    setTabs((current) => current.map((item) =>
      item.document === document ? { ...item, ...patch } : item,
    ));
  }

  async function loadRemoteFileTab(tab: RemoteFileEditorTab) {
    try {
      const result = await read(tab);
      if (result.is_binary || !result.editable || result.encoding !== "utf-8") {
        throw new Error(t("此文件无法作为 UTF-8 文本编辑。", "This file cannot be edited as UTF-8 text."));
      }
      update(tab.document, {
        document: new RemoteFileDocument(result.content),
        dirty: false,
        error: null,
        metadata: result.metadata,
        saveState: "ready",
        statusMessage: t("就绪", "Ready"),
      });
    } catch (error) {
      const message = formatError(error);
      update(tab.document, { error: message, saveState: "read-error", statusMessage: message });
    }
  }

  function handleRemoteFileChange(document: RemoteFileDocument, dirty: boolean) {
    setTabs((current) => current.map((tab) => {
      if (tab.document !== document || tab.dirty === dirty) return tab;
      if (tab.saveState === "saving") return tab;
      if (tab.saveState === "loading" || tab.saveState === "read-error") return { ...tab, dirty };
      return {
        ...tab,
        dirty,
        error: null,
        saveState: dirty ? "dirty" : "ready",
        statusMessage: dirty ? t("已修改", "Modified") : t("就绪", "Ready"),
      };
    }));
  }

  async function saveRemoteFile(tabId: string, overwrite = false) {
    const tab = tabs.find((item) => item.id === tabId);
    if (!tab?.metadata || tab.saveState === "loading" || tab.saveState === "read-error" ||
        tab.saveState === "saving") return;
    const { document, metadata } = tab;
    const snapshot = document.beginSave(overwrite);
    if (snapshot === undefined) return;
    if (snapshot === null) {
      handleRemoteFileChange(document, false);
      return;
    }
    update(document, { dirty: true, error: null, saveState: "saving", statusMessage: t("保存中", "Saving") });

    let nextMetadata: RemoteFileMetadata;
    try {
      nextMetadata = await write({
        connectionId: tab.connectionId,
        content: snapshot.content,
        expectedMtime: metadata.mtime,
        expectedSize: metadata.size,
        overwrite,
        path: tab.path,
      }, metadata);
    } catch (error) {
      const dirty = document.finishSave(false);
      if (dirty === undefined) return;
      const conflict = typeof error === "object" && error !== null &&
        "code" in error && error.code === "remote_file_conflict";
      const message = formatError(error);
      update(document, {
        dirty, error: message, saveState: conflict ? "conflict" : "error",
        statusMessage: conflict ? t("远端已变化", "Changed remotely") : message,
      });
      if (conflict) onConflict(metadata);
      return;
    }
    const dirty = document.finishSave(true);
    if (dirty !== undefined) {
      update(document, {
        dirty, error: null, metadata: nextMetadata, saveState: dirty ? "dirty" : "saved",
        statusMessage: dirty ? t("已修改", "Modified") : t("已保存", "Saved"),
      });
    }
    onSaved(tab);
  }

  function reloadRemoteFile(tabId: string) {
    const tab = tabs.find((item) => item.id === tabId);
    if (!tab || tab.saveState === "saving" || tab.saveState === "loading") return;
    update(tab.document, { error: null, saveState: "loading", statusMessage: t("读取中", "Reading") });
    return loadRemoteFileTab(tab);
  }

  function discardRemoteFileChanges(tabId: string) {
    const tab = tabs.find((item) => item.id === tabId);
    if (!tab?.dirty || tab.saveState === "loading" || tab.saveState === "saving" ||
        tab.saveState === "read-error") return;
    update(tab.document, {
      document: new RemoteFileDocument(tab.document.savedContent),
      dirty: false, error: null, saveState: "ready", statusMessage: t("已放弃更改", "Changes discarded"),
    });
  }

  return { loadRemoteFileTab, handleRemoteFileChange, saveRemoteFile, reloadRemoteFile, discardRemoteFileChanges };
}
