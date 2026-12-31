import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaults } from "../../src/config.js";
import { initialState } from "../../src/core/state.js";
import { ViewController, type ViewFacts } from "../../src/core/view-state.js";
import type { Tmux } from "../../src/adapters/tmux/client.js";

function fixture(storeDirectory: string): ViewFacts {
  const state = initialState({ columns: 120, rows: 30 }, "test", null);
  state.agent = {
    pane: "%1",
    pid: 1,
    alive: true,
    ready: true,
    exitCode: null,
    signal: null,
  };
  state.editor = {
    pane: "%2",
    pid: 2,
    alive: true,
    ready: true,
    exitCode: null,
    signal: null,
  };
  state.bridge = true;
  return {
    state,
    metadata: {
      version: 1,
      workspace: storeDirectory,
      display: "/tmp/界é#workspace",
      instance: "test",
      runtime: storeDirectory,
      session: "test",
      window: "test",
      state,
      versions: { pi: "test", tmux: "test", node: "test" },
      updated: 0,
      clientPid: null,
    },
    config: { ...defaults, ui: { ...defaults.ui, glyphs: "ascii" } },
    telemetry: null,
    timeline: [],
    slash: { ide: true, pinevim: true },
    themesCopied: false,
    welcome: false,
    storeDirectory,
  };
}

function recorder() {
  const statuses: string[] = [];
  const popups: Parameters<Tmux["popup"]>[] = [];
  const notifications: Parameters<Tmux["notifyBranded"]>[] = [];
  let failStatus = false;
  let failPopup = false;
  const tmux: Pick<Tmux, "status" | "popup" | "notifyBranded"> = {
    async status(message) {
      if (failStatus) throw new Error("status unavailable");
      statuses.push(message);
    },
    async popup(...args) {
      if (failPopup) throw new Error("popup unavailable");
      popups.push(args);
    },
    async notifyBranded(...args) {
      notifications.push(args);
    },
  };
  return {
    statuses,
    popups,
    notifications,
    tmux,
    failStatus: (value: boolean) => {
      failStatus = value;
    },
    failPopup: () => {
      failPopup = true;
    },
  };
}

describe("controller presentation boundary", () => {
  it("caches only successful status writes and refreshes changed facts", async () => {
    const r = recorder();
    const view = new ViewController(r.tmux, "helper");
    const facts = fixture("/tmp/synthetic");
    r.failStatus(true);
    await assert.rejects(view.renderStatus(facts), /status unavailable/);
    r.failStatus(false);
    await view.renderStatus(facts);
    await view.renderStatus(facts);
    assert.equal(r.statuses.length, 1);
    facts.state.bridge = false;
    await view.renderStatus(facts);
    assert.equal(r.statuses.length, 2);
    assert.notEqual(r.statuses[0], r.statuses[1]);
    assert.match(view.status(facts), /bridge disconnected/);
    assert.match(view.status(facts), /editor running, hidden/);
  });

  it("routes each panel and falls back to the plain status/help toast", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pinevim-view-"));
    try {
      const r = recorder();
      const view = new ViewController(r.tmux, "helper");
      const facts = fixture(dir);
      for (const kind of ["help", "status", "timeline", "insights"] as const) {
        await view.showPanel(kind, facts);
      }
      assert.equal(r.popups.length, 4);
      assert.equal(r.notifications.length, 0);
      for (const popup of r.popups) {
        assert.equal(popup[2], process.execPath);
        assert.equal(popup[3], "helper");
        assert.ok(popup[0].length > 0);
      }
      r.failPopup();
      await view.showPanel("help", facts);
      await view.showPanel("status", facts);
      assert.match(r.notifications[0]?.[0] ?? "", /F12 then i IDE/);
      assert.equal(r.notifications[1]?.[0], view.status(facts));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("preserves child environment mode, welcome, and absent budget flags", () => {
    const view = new ViewController(recorder().tmux, "helper");
    const facts = fixture("/tmp/synthetic");
    const env = view.uiEnvironment(facts);
    assert.equal(env.PINEVIM_IDE, "0");
    assert.equal(env.PINEVIM_STATE_DIR, facts.storeDirectory);
    assert.equal(env.PINEVIM_BUDGET_WARN, undefined);
    assert.equal(env.PINEVIM_WELCOME, undefined);
    facts.state.mode = "IDE_WITH_AGENT";
    const resumed = view.uiEnvironment({
      ...facts,
      welcome: true,
      config: {
        ...facts.config,
        ui: { ...facts.config.ui, budget: { warnAt: 1, stopAt: 2 } },
      },
    });
    assert.equal(resumed.PINEVIM_IDE, "1");
    assert.equal(resumed.PINEVIM_WELCOME, "1");
    assert.equal(resumed.PINEVIM_BUDGET_WARN, "1");
    assert.equal(resumed.PINEVIM_BUDGET_STOP, "2");
  });
});
