import { useEffect, useRef, useState } from "react";
import type { RemoteFileDocument } from "./remoteFileDocument";
import type { RemoteFileEditorTab } from "./remoteFileEditorTypes";

export function useRemoteFileEditorTabs() {
  const [remoteFileTabs, setRemoteFileTabs] = useState<RemoteFileEditorTab[]>([]);
  const openDocuments = useRef(new Set<RemoteFileDocument>());
  useEffect(() => {
    const next = new Set(remoteFileTabs.map((tab) => tab.document));
    for (const document of openDocuments.current) {
      if (!next.has(document)) document.dispose();
    }
    openDocuments.current = next;
  }, [remoteFileTabs]);

  useEffect(() => () => {
    for (const document of openDocuments.current) document.dispose();
    openDocuments.current.clear();
  }, []);

  return [remoteFileTabs, setRemoteFileTabs] as const;
}
