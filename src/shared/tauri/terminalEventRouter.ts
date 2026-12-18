import type {
  TerminalConnectProgressEvent,
  TerminalOutputEvent,
  TerminalStateChangedEvent,
} from "../../features/terminal/terminalTypes";

interface TerminalHandlers {
  output: (event: TerminalOutputEvent) => void;
  closed: (event: TerminalStateChangedEvent) => void;
}

interface Warmup {
  output?: (event: TerminalOutputEvent) => void;
  chunks: number[][];
  cursor?: number;
  closed?: TerminalStateChangedEvent;
}

export class TerminalEventRouter {
  private readonly captures = new Map<string, Warmup>();
  private readonly sessions = new Map<string, TerminalHandlers>();
  private readonly progressHandlers = new Map<string, (event: TerminalConnectProgressEvent) => void>();

  hasCapture(requestId: string) {
    return this.captures.has(requestId);
  }

  capture(requestId: string, output?: Warmup["output"]) {
    const capture: Warmup = { output, chunks: [] };
    return this.register(this.captures, requestId, capture);
  }

  // React may still have an uncommitted initialOutput append at the handoff.
  takeWarmup(requestId: string, consumedBytes: number) {
    const capture = this.captures.get(requestId);
    if (!capture) return;
    this.captures.delete(requestId);
    const tail: number[] = [];
    for (const data of capture.chunks) {
      if (consumedBytes < data.length) {
        tail.push(...data.slice(consumedBytes));
      }
      consumedBytes = Math.max(0, consumedBytes - data.length);
    }
    return { tail, cursor: capture.cursor, closed: capture.closed };
  }

  bind(sessionId: string, handlers: TerminalHandlers) {
    return this.register(this.sessions, sessionId, handlers);
  }

  onProgress(requestId: string, handler: (event: TerminalConnectProgressEvent) => void) {
    return this.register(this.progressHandlers, requestId, handler);
  }

  progress(event: TerminalConnectProgressEvent) {
    this.progressHandlers.get(event.request_id)?.(event);
  }

  output(event: TerminalOutputEvent) {
    const capture = event.request_id && this.captures.get(event.request_id);
    if (capture) {
      capture.chunks.push(event.data);
      capture.cursor = event.output_cursor ?? capture.cursor;
      capture.output?.(event);
      return;
    }
    this.sessions.get(event.session_id)?.output(event);
  }

  closed(event: TerminalStateChangedEvent) {
    const capture = event.request_id && this.captures.get(event.request_id);
    if (capture) {
      capture.closed = event;
      return;
    }
    this.sessions.get(event.session_id)?.closed(event);
  }

  private register<T>(map: Map<string, T>, key: string, value: T) {
    map.set(key, value);
    return () => {
      if (map.get(key) === value) map.delete(key);
    };
  }
}
