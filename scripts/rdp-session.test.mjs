import test from "node:test";
import assert from "node:assert/strict";
import { RdpLaunchTracker, nativeRdpOpenAction, rdpAction, shouldSwitchAfterRdpClose } from "../src/features/layout/rdpSession.ts";

test("the native add menu rechecks the saved profile and never duplicates a pending launch", () => {
  const profile = { protocol: "rdp" };
  assert.equal(nativeRdpOpenAction(profile), "open");
  assert.equal(nativeRdpOpenAction(profile, "launching"), null);
  assert.equal(nativeRdpOpenAction(profile, "native"), "open");
  assert.equal(nativeRdpOpenAction(profile, "error"), "retry");
  assert.equal(nativeRdpOpenAction(undefined), null);
  assert.equal(nativeRdpOpenAction({ protocol: "ssh" }), null);
  for (const runner of [{ render_mode: "external" }, { render_mode: "custom" }, { preferred_runner: "custom" }]) {
    assert.equal(nativeRdpOpenAction({ ...profile, rdp: { runner } }), null);
  }
});

test("native retry is owned by the host and a pending launch cannot start twice", () => {
  assert.equal(rdpAction("native"), "reveal");
  assert.equal(rdpAction("error"), "retry");
  assert.equal(rdpAction("external"), null);
  assert.equal(rdpAction("launching"), null);
  const launches = new RdpLaunchTracker();
  assert.equal(launches.begin("tab"), true);
  assert.equal(launches.begin("tab"), false);
  launches.finish("tab");
  assert.equal(launches.begin("tab"), true);
});

test("early login and close are replayed in order only for the matching launch", () => {
  const launches = new RdpLaunchTracker();
  launches.begin("a");
  launches.begin("b");
  launches.buffer({session_id: "second", phase: "ready"});
  launches.buffer({session_id: "second", phase: "closed"});
  assert.deepEqual(launches.finish("a", "first"), []);
  assert.deepEqual(launches.finish("b", "second").map(e => e.phase), ["ready", "closed"]);
  launches.buffer({session_id: "stale", phase: "closed"});
  launches.begin("c");
  assert.deepEqual(launches.finish("c", "stale"), []);
});

test("closing the last selected RDP tab in the background leaves the workspace alone", () => {
  for (const mode of ["home", "local", "ssh", "vnc"]) {
    assert.equal(shouldSwitchAfterRdpClose(mode, "a", new Set(["a"])), false);
  }
  assert.equal(shouldSwitchAfterRdpClose("rdp", "a", new Set(["b"])), false);
  assert.equal(shouldSwitchAfterRdpClose("rdp", "a", new Set(["a"])), true);
});
