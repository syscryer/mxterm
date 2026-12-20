import type { RdpSessionPhaseEvent } from "../connections/connectionTypes";

export type RdpSessionStatus = "launching" | "external" | "embedded" | "native" | "error";
export type RdpLifecycleEvent = RdpSessionPhaseEvent | { session_id: string; phase: "closed" };

export function rdpAction(status: RdpSessionStatus) {
  if (status === "native") return "reveal";
  if (status === "error") return "retry";
  return null;
}

export function shouldSwitchAfterRdpClose(mode: string, activeId: string | null, closing: Set<string>) {
  return mode === "rdp" && activeId !== null && closing.has(activeId);
}

// Native events can arrive before the launch reply supplies its backend session id.
// Keep them only during pending launches, without matching by connection or title.
export class RdpLaunchTracker {
  private pending = new Set<string>();
  private early = new Map<string, RdpLifecycleEvent[]>();

  begin(tabId: string) {
    if (this.pending.has(tabId)) return false;
    this.pending.add(tabId);
    return true;
  }

  buffer(event: RdpLifecycleEvent) {
    if (this.pending.size === 0) return;
    const events = this.early.get(event.session_id) ?? [];
    events.push(event);
    this.early.set(event.session_id, events);
  }

  finish(tabId: string, sessionId?: string) {
    this.pending.delete(tabId);
    const events = sessionId ? this.early.get(sessionId) : undefined;
    if (sessionId) this.early.delete(sessionId);
    if (this.pending.size === 0) this.early.clear();
    return events ?? [];
  }
}
