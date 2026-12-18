// The AI snapshot follows accepted xterm batches, including the startup handoff.
// Retain enough UTF-16 units for 12,000 code points, even for all-astral text.
const maxChars = 12_000;
const maxUnits = maxChars * 2;

export interface RecentTerminalOutput {
  read: () => string;
  hasText: () => boolean;
  subscribe: (listener: () => void) => () => void;
}

class OutputTail {
  private chunks: string[] = [];
  private units = 0;
  private trailingWhitespace = maxChars;
  readonly listeners = new Set<() => void>();

  get hasText() {
    return this.trailingWhitespace < maxChars;
  }

  append(batch: string) {
    const text = batch.includes("\x1b")
      ? batch.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
      : batch;
    if (!text) return;

    const wasAvailable = this.hasText;
    const trimmedLength = text.trimEnd().length;
    this.trailingWhitespace = trimmedLength
      ? text.length - trimmedLength
      : Math.min(maxChars, this.trailingWhitespace + text.length);

    if (text.length >= maxUnits) {
      this.chunks = [text.slice(-maxUnits)];
      this.units = maxUnits;
    } else {
      const last = this.chunks.length - 1;
      if (last >= 0 && this.chunks[last].length + text.length <= 1024) {
        this.chunks[last] += text;
      } else {
        this.chunks.push(text);
      }
      this.units += text.length;
      while (this.units > maxUnits) {
        const excess = this.units - maxUnits;
        const head = this.chunks[0];
        if (head.length <= excess) {
          this.chunks.shift();
          this.units -= head.length;
        } else {
          this.chunks[0] = head.slice(excess);
          this.units -= excess;
        }
      }
    }
    if (wasAvailable !== this.hasText) {
      this.listeners.forEach((listener) => listener());
    }
  }

  read() {
    const text = this.chunks.join("");
    if (text.length <= maxChars) return text;
    return Array.from(text).slice(-maxChars).join("");
  }
}

export class TerminalRecentOutputStore {
  private readonly tails = new Map<string, OutputTail>();

  private getOrCreate(tabId: string) {
    let tail = this.tails.get(tabId);
    if (!tail) {
      tail = new OutputTail();
      this.tails.set(tabId, tail);
    }
    return tail;
  }

  readonly append = (tabId: string, batch: string) => {
    if (batch) this.getOrCreate(tabId).append(batch);
  };

  sourceFor(tabId: string): RecentTerminalOutput {
    return {
      read: () => this.tails.get(tabId)?.read() ?? "",
      hasText: () => this.tails.get(tabId)?.hasText ?? false,
      subscribe: (listener) => {
        const { listeners } = this.getOrCreate(tabId);
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    };
  }

  retain(tabIds: ReadonlySet<string>) {
    for (const tabId of this.tails.keys()) {
      if (!tabIds.has(tabId)) this.tails.delete(tabId);
    }
  }
}
