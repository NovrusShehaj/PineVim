import assert from "node:assert/strict";
import { test } from "node:test";
import { Coalescer } from "../../src/adapters/tmux/events.js";
import {
  MAX_QUEUE,
  Peer,
  type RecordMessage,
} from "../../src/control/protocol.js";

/**
 * A Peer over a stub socket. The stub captures what the peer writes and lets
 * the test feed inbound records through the same `data` handler a real socket
 * would use. No filesystem socket, no POSIX permissions needed.
 */
function makePeer(): {
  peer: Peer;
  written: string[];
  sendInbound: (m: RecordMessage) => void;
  close: () => void;
} {
  const written: string[] = [];
  const listeners: Record<string, ((...args: unknown[]) => void)[]> = {};
  const socket = {
    on: (event: string, cb: (...args: unknown[]) => void) => {
      (listeners[event] ??= []).push(cb);
      return socket;
    },
    write: (chunk: string | Buffer) => {
      written.push(String(chunk));
      return true;
    },
    destroy: () => {
      for (const cb of listeners.close ?? []) cb();
    },
    writableLength: 0,
  } as unknown as import("node:net").Socket;
  const peer = new Peer(socket);
  const sendInbound = (m: RecordMessage) => {
    for (const cb of listeners.data ?? [])
      (cb as (chunk: Buffer) => void)(Buffer.from(JSON.stringify(m) + "\n"));
  };
  return { peer, written, sendInbound, close: () => socket.destroy() };
}

const intent = (requestId: string): RecordMessage => ({
  version: 1,
  requestId,
  generation: 1,
  epoch: "epoch",
  type: "intent",
  payload: { intent: "status" },
});

test("Coalescer runs the callback once and re-arms for the next burst", async () => {
  let calls = 0;
  const c = new Coalescer(() => calls++);
  c.schedule();
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(calls, 1);
  c.schedule();
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(calls, 2);
  c.close();
});

test("Coalescer collapses a burst into one call and never waits more than 150ms", async () => {
  const started = Date.now();
  let firedAt: number | null = null;
  const c = new Coalescer(() => {
    firedAt = Date.now();
  });
  // Six schedules spaced 25ms apart: the window anchored at the first call
  // must still fire by 150ms after it, not 50ms after the last call.
  for (let i = 0; i < 6; i++) {
    c.schedule();
    await new Promise((r) => setTimeout(r, 25));
  }
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(firedAt !== null, "burst eventually fires");
  assert.ok(
    firedAt! - started < 250,
    "burst fires within the 150ms cap plus timer slack",
  );
  c.close();
});

test("Coalescer close() cancels a pending call", async () => {
  let calls = 0;
  const c = new Coalescer(() => calls++);
  c.schedule();
  c.close();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(calls, 0);
});

test("Peer ignores a duplicate request id inside the window and keeps the socket open", async () => {
  const { peer, written, sendInbound, close } = makePeer();
  let handled = 0;
  peer.handler = async () => {
    handled++;
    return {};
  };
  sendInbound(intent("dup-1"));
  sendInbound(intent("dup-1"));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(handled, 1, "handler runs once for a duplicated id");
  assert.equal(peer.closed, false, "duplicate does not close the peer");
  assert.equal(
    written.filter((l) => l.includes('"ack"')).length,
    1,
    "only one ack is written",
  );
  close();
});

test("Peer evicts the oldest id after 1024 entries, then re-accepts it", async () => {
  const { peer, sendInbound, close } = makePeer();
  const seen: string[] = [];
  peer.handler = async (m) => {
    seen.push(m.requestId);
    return {};
  };
  // Feed in small batches, flushing between them, so the in-flight count
  // stays under the MAX_QUEUE burst cap: the test targets the 1024-entry
  // dedup window, not the in-flight close. A flush drains each batch's
  // handler promises (and their .finally decrements) before the next batch.
  const flush = () => new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 1024; i += 16) {
    for (let j = i; j < Math.min(i + 16, 1024); j++)
      sendInbound(intent(`id-${j}`));
    await flush();
  }
  assert.equal(seen.length, 1024);
  // id-0 is still in the window: a replay is ignored.
  sendInbound(intent("id-0"));
  await flush();
  assert.equal(seen.length, 1024, "replay inside the window is ignored");
  // One more distinct id pushes id-0 out of the 1024-entry window.
  sendInbound(intent("id-1024"));
  await flush();
  assert.equal(seen.length, 1025);
  // Now id-0 is forgotten, so a replay is processed again.
  sendInbound(intent("id-0"));
  await flush();
  assert.equal(seen.length, 1026, "evicted id is accepted again");
  assert.equal(peer.closed, false);
  close();
});

test("Peer rejects new requests once the pending queue is full", async () => {
  const { peer } = makePeer();
  const promises: Promise<unknown>[] = [];
  // MAX_QUEUE pending requests, none answered: the 65th must reject
  // immediately instead of queueing unboundedly.
  for (let i = 0; i < MAX_QUEUE; i++) {
    promises.push(peer.request("status", {}).catch(() => null));
  }
  await assert.rejects(
    peer.request("status", {}),
    /Control connection unavailable or queue full/,
  );
  peer.close();
  await Promise.all(promises);
});
