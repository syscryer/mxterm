import assert from "node:assert/strict";
import test from "node:test";
import { TerminalEventRouter } from "../src/shared/tauri/terminalEventRouter.ts";
import { TerminalOutputAcks, TerminalOutputQueue } from "../src/features/terminal/terminalOutputFlow.ts";
import { TerminalStream } from "../src/features/terminal/terminalStream.ts";

function parser() {
  const tasks = [];
  const writes = [];
  const queue = new TerminalOutputQueue({
    maxBatchChars: 4,
    schedule(run) {
      tasks.push(run);
      return () => tasks.splice(tasks.indexOf(run), 1);
    },
    write(text, parsed) {
      writes.push(text);
      tasks.push(parsed);
    },
  });
  return {
    queue, writes, tasks,
    async step() {
      assert.ok(tasks.length);
      tasks.shift()();
      await Promise.resolve();
    },
    async drain() {
      while (tasks.length) await this.step();
    },
  };
}

function attach(events, target, id, acknowledgements = []) {
  return new TerminalStream({
    events, queue: target.queue, sessionId: id, requestId: "request-" + id,
    acks: new TerminalOutputAcks(async (cursor) => acknowledgements.push(cursor)),
    normalize: (data) => data,
    onDecoded() {},
    onHandoff() {},
    onClosed(_event, retiring) {
      if (retiring) return;
      void target.queue.whenParsed().then((parsed) => {
        if (parsed) target.writes.push("[closed]");
      });
    },
  });
}

const output = (id, data, cursor) => ({
  session_id: id, request_id: "request-" + id, data: [...data], output_cursor: cursor,
});
const close = (id) => ({
  session_id: id, request_id: "request-" + id, state: "closed", exit_status: 0,
});

test("warmup consumes only missing bytes, including a split UTF-8 sequence and early exit", async () => {
  const events = new TerminalEventRouter();
  const target = parser();
  const bytes = new TextEncoder().encode("a终端-tail");
  events.capture("request-a");
  events.output(output("a", bytes.slice(0, 2), 1024));
  events.output(output("a", bytes.slice(2), 2048));
  events.closed(close("a"));
  const stream = attach(events, target, "a");
  stream.appendInitial([...bytes.slice(0, 2)]);
  stream.appendInitial([...bytes.slice(0, 5)]);
  stream.finishStartup();
  stream.appendInitial([...bytes]);
  events.output(output("a", [120], 3072));
  assert.deepEqual(target.writes, []);
  await target.drain();
  assert.equal(target.writes.join(""), "a终端-tail[closed]");
});

test("ACK follows parser completion of the prefix even with more data queued", async () => {
  const events = new TerminalEventRouter();
  const target = parser();
  const acks = [];
  events.capture("request-a");
  events.output(output("a", Buffer.from("abcdefgh"), 65536));
  const stream = attach(events, target, "a", acks);
  stream.finishStartup();
  events.output(output("a", Buffer.from("ijkl"), 98304));
  events.output(output("a", Buffer.from("mnop"), 131072));
  for (let i = 0; i < 3; i++) await target.step();
  assert.deepEqual(acks, []);
  await target.step();
  assert.deepEqual(acks, [65536]);
  await target.drain();
  assert.deepEqual(acks, [65536, 131072]);
  assert.equal(target.writes.join(""), "abcdefghijklmnop");
});

test("a blocked parser cannot stall another session or acknowledge unparsed output", async () => {
  const events = new TerminalEventRouter();
  const slow = parser();
  const fast = parser();
  const slowAcks = [];
  const fastAcks = [];
  attach(events, slow, "slow", slowAcks).finishStartup();
  attach(events, fast, "fast", fastAcks).finishStartup();
  events.output(output("slow", [65], 65536));
  await slow.step();
  events.output(output("fast", [66], 65536));
  await fast.drain();
  assert.deepEqual(fast.writes, ["B"]);
  assert.deepEqual(fastAcks, [65536]);
  const done = slow.queue.whenParsed();
  slow.queue.dispose();
  await slow.drain();
  assert.equal(await done, false);
  assert.deepEqual(slowAcks, []);
});

test("close flushes decoder before reconnect, stale packets cannot reach the replacement", async () => {
  const events = new TerminalEventRouter();
  const target = parser();
  const first = attach(events, target, "old");
  first.finishStartup();
  events.output(output("old", [65, 0xe4], 1024));
  await target.step();
  events.closed(close("old"));
  const ready = target.queue.whenParsed();
  events.capture("request-new");
  events.output(output("new", [66], 1024));
  await target.drain();
  assert.equal(await ready, true);
  attach(events, target, "new").finishStartup();
  events.output(output("old", [88], 2048));
  events.closed(close("old"));
  events.output(output("new", [67], 2048));
  await target.drain();
  assert.equal(target.writes.join(""), "A�[closed]BC");
});

test("manual reconnect waits for reader EOF after close command and preserves late output", async () => {
  const events = new TerminalEventRouter();
  const target = parser();
  const stream = attach(events, target, "a");
  stream.finishStartup();
  let retired = false;
  const finished = stream.retire(async () => {}).then(() => { retired = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(retired, false);
  events.output(output("a", Buffer.from("tail"), 1024));
  events.closed(close("a"));
  await finished;
  const parsed = target.queue.whenParsed();
  await target.drain();
  assert.equal(await parsed, true);
  assert.equal(target.writes.join(""), "tail");
  events.capture("request-new");
  events.output(output("new", [65], 1024));
  events.closed(close("new"));
  attach(events, target, "new").finishStartup();
  await target.drain();
  assert.equal(target.writes.join(""), "tailA[closed]");
});

test("a rejected close leaves the old route usable and a later real close visible", async () => {
  const events = new TerminalEventRouter();
  const target = parser();
  const stream = attach(events, target, "a");
  stream.finishStartup();
  await assert.rejects(stream.retire(async () => { throw new Error("close failed"); }), /close failed/);
  events.output(output("a", Buffer.from("ok"), 1024));
  events.closed(close("a"));
  await target.drain();
  assert.equal(target.writes.join(""), "ok[closed]");
});

test("a stale unsubscribe cannot remove a replacement listener", () => {
  const events = new TerminalEventRouter();
  const calls = [];
  const stop = events.bind("a", { output: () => calls.push("stale"), closed() {} });
  const current = events.bind("a", { output: () => calls.push("current"), closed() {} });
  stop();
  events.output(output("a", [65], 1024));
  current();
  events.output(output("a", [66], 2048));
  assert.deepEqual(calls, ["current"]);
});
