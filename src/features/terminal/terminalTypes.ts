import type { ConnectionAuthKind } from "../connections/connectionTypes";
export type { LocalTerminalOpenRequest } from "./localTerminalTypes";

export interface TerminalConnectRequest {
  request_id?: string;
  connection_id?: string;
  host: string;
  port: number;
  username: string;
  auth_kind?: ConnectionAuthKind;
  password?: string;
  private_key_path?: string;
  private_key_passphrase?: string;
  cols: number;
  rows: number;
}

export interface TerminalOutputEvent {
  output_cursor?: number;
  session_id: string;
  request_id: string | null;
  data: number[];
}

export interface TerminalStateChangedEvent {
  session_id: string;
  request_id: string | null;
  state: "closed";
  exit_status: number | null;
}

export interface TerminalConnectProgressEvent {
  request_id: string;
  stage: string;
  message: string;
}
