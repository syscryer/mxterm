import { t } from "../../shared/i18n/language.ts";
import type { TerminalEventRouter } from "../../shared/tauri/terminalEventRouter";
import type { TerminalOutputQueue, TerminalOutputAcks } from "./terminalOutputFlow";
import type { TerminalStateChangedEvent } from "./terminalTypes";

interface StreamOptions {
  events: TerminalEventRouter;
  queue: TerminalOutputQueue;
  acks: TerminalOutputAcks;
  requestId: string;
  sessionId: string;
  normalize: (data: string) => string;
  onDecoded: (data: string) => void;
  onClosed: (event: TerminalStateChangedEvent, retiring: boolean) => void;
  onHandoff: () => void;
}

export class TerminalStream {
  private readonly options: StreamOptions;
  private readonly decoder = new TextDecoder();
  private readonly stop: () => void;
  private initialBytes = 0;
  private startup: string | null = "";
  private closed = false;
  private retired?: () => void;
  private startupCursor?: number;

  constructor(options: StreamOptions) {
    this.options = options;
    this.stop = options.events.bind(options.sessionId, {
      output: (event) => {
        this.decode(event.data);
        if (this.startup !== null) this.startupCursor = event.output_cursor ?? this.startupCursor;
        else options.acks.track(options.queue, event.output_cursor);
      },
      closed: (event) => this.close(event),
    });
  }

  appendInitial(data: number[]) {
    if (this.startup === null || data.length <= this.initialBytes) return;
    this.decode(data.slice(this.initialBytes));
    this.initialBytes = data.length;
  }

  finishStartup() {
    if (this.startup === null) return;
    const { events, requestId, normalize, queue, acks, onHandoff } = this.options;
    const capture = events.takeWarmup(requestId, this.initialBytes);
    if (capture?.tail.length) this.decode(capture.tail);
    if (this.startup) queue.enqueue(normalize(this.startup));
    this.startup = null;
    acks.track(queue, this.startupCursor ?? capture?.cursor);
    onHandoff();
    if (capture?.closed) this.close(capture.closed);
  }

  // A successful close command only requests shutdown. The reader sends
  // its last data before the closed event, which is the actual boundary.
  async retire(close: () => Promise<void>) {
    this.finishStartup();
    if (this.closed) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        this.retired = resolve;
        timer = setTimeout(() => reject(new Error(t("等待原终端关闭超时", "Timed out closing the previous terminal"))), 10_000);
        close().catch((error: unknown) => {
          // Reader removal can win the race with terminal_close. The final
          // event may still be in transit in that case.
          if (typeof error === "object" && error && "code" in error &&
              error.code === "terminal_session_missing") return;
          reject(error);
        });
      });
    } finally {
      clearTimeout(timer);
      this.retired = undefined;
    }
  }

  dispose() {
    this.stop();
    this.options.acks.dispose();
    this.retired?.();
  }

  private close(event: TerminalStateChangedEvent) {
    this.finishStartup();
    if (this.closed) return;
    this.closed = true;
    const tail = this.decoder.decode();
    if (tail) this.write(tail);
    this.dispose();
    this.options.onClosed(event, Boolean(this.retired));
  }

  private decode(data: number[]) {
    this.write(this.decoder.decode(Uint8Array.from(data), { stream: true }));
  }

  private write(data: string) {
    this.options.onDecoded(data);
    if (this.startup !== null) this.startup += data;
    else this.options.queue.enqueue(data);
  }
}
