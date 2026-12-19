import type { RemoteFileDocument } from "./remoteFileDocument";
import type { RemoteFileMetadata } from "../files/remoteFileTypes";

export type RemoteFileSaveState =
  | "loading"
  | "ready"
  | "dirty"
  | "saving"
  | "saved"
  | "read-error"
  | "error"
  | "conflict";

export interface RemoteFileEditorTab {
  connectionId: string;
  connectionName: string;
  document: RemoteFileDocument;
  dirty: boolean;
  error: string | null;
  id: string;
  metadata: RemoteFileMetadata | null;
  name: string;
  path: string;
  saveState: RemoteFileSaveState;
  statusMessage: string | null;
}
