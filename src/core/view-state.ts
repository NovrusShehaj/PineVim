import {
  statusOptionValue,
  paletteForStatus,
  type AgentTelemetry,
} from "../adapters/tmux/statusline.js";
import {
  helpPanelLines,
  insightsPanelLines,
  statusPanelLines,
  timelinePanelLines,
} from "../adapters/tmux/panels.js";
import { readInsights } from "../piui/run-store.js";
import { themeDirectory } from "../piui/theme.js";
import type { TimelineEntry } from "../piui/runs.js";
import type { State } from "./state.js";
import { plain, recoveryCopy } from "../diagnostics.js";
import { tooSmall } from "./layout.js";
import type { Tmux } from "../adapters/tmux/client.js";
import type { Config } from "../config.js";
import type { Metadata } from "../persistence.js";

/**
 * Presentation slice of the controller: everything that renders the UI for the
 * user (status line, popups, Pi child environment) but owns no
 * lifecycle state of its own beyond a render cache and the facts it is handed.
 *
 * Extracted from controller.ts unchanged. The controller still owns lifecycle
 * (start/reconcile/apply/persist/quit/retry/finish) and the serialized queue;
 * this class is the pure "what does the user see" layer.
 */
export interface ViewFacts {
  readonly state: State;
  readonly metadata: Metadata;
  readonly config: Config;
  /** Decoded bridge telemetry; null when the bridge is down. */
  readonly telemetry: AgentTelemetry | null;
  /** Closed-run history reported by the bridge. */
  readonly timeline: TimelineEntry[];
  /** Slash-command ownership as reported by the bridge. */
  readonly slash: { ide: boolean; pinevim: boolean };
  /** Whether bundled themes were installed into Pi's dir at startup. */
  readonly themesCopied: boolean;
  /** Whether this launch is the first-ever (welcome banner) launch. */
  readonly welcome: boolean;
  /** State directory used to read the durable run index. */
  readonly storeDirectory: string;
}

export class ViewController {
  private lastStatus = "";

  constructor(
    private readonly tmux: Pick<Tmux, "status" | "popup" | "notifyBranded">,
    private readonly helperPath: string,
  ) {}

  /** Plain legacy status line (used as the popup fallback and status intent). */
  status(facts: ViewFacts): string {
    const { state, metadata, config } = facts;
    const agent = !state.agent?.alive
      ? "agent unavailable; prefix r retry"
      : !state.bridge
        ? "bridge disconnected; --resume"
        : state.busy
          ? "agent running"
          : "agent waiting";
    const hidden =
      state.mode === "CHAT_ONLY" && state.editor?.alive
        ? " | editor running, hidden"
        : "";
    const warning = tooSmall(state.geometry)
      ? " | resize to 60x16"
      : state.compact && state.mode === "IDE_WITH_AGENT"
        ? " | compact: prefix Tab switches"
        : "";
    const collision =
      state.bridge && !facts.slash.pinevim
        ? " | /pinevim collision"
        : state.bridge && !facts.slash.ide
          ? " | /ide collision"
          : "";
    const editor = state.editor?.alive
      ? "editor alive"
      : `editor exited ${state.editor?.signal ?? state.editor?.exitCode ?? "not started"}`;
    return plain(
      `${metadata.display.slice(0, 100)} | ${state.mode} | ${state.focus} | ${agent}${hidden}${warning}${collision} | ${editor} | PineVim 0.1.0; Pi ${metadata.versions.pi}; ${metadata.versions.tmux}; Node ${metadata.versions.node} | ${config.prefix} ? help`,
      500,
    );
  }

  /** Themed tmux status option value; suppresses no-op writes. */
  async renderStatus(facts: ViewFacts): Promise<void> {
    const s = facts.state;
    const palette = paletteForStatus(
      facts.config.ui.theme,
      facts.config.ui.glyphs === "ascii",
    );
    const styled = statusOptionValue(
      {
        state: s,
        workspace: facts.metadata.display,
        prefix: facts.config.prefix,
        telemetry: s.bridge ? facts.telemetry : null,
        ascii: facts.config.ui.glyphs === "ascii",
        theme: facts.config.ui.theme,
      },
      true,
      palette,
    );
    if (styled !== this.lastStatus) {
      await this.tmux.status(styled);
      this.lastStatus = styled;
    }
  }

  /** Environment flags for the Pi child: UI config + IDE view marker. */
  uiEnvironment(facts: ViewFacts): Record<string, string> {
    const { config, state, welcome } = facts;
    const env: Record<string, string> = {
      PINEVIM_UI_PREFIX: config.prefix,
      PINEVIM_UI: config.ui.enabled ? "1" : "0",
      PINEVIM_UI_MOTION: config.ui.motion,
      PINEVIM_UI_GLYPHS: config.ui.glyphs,
      PINEVIM_UI_THEME: config.ui.theme,
      PINEVIM_THEME_DIR: themeDirectory(),
      ...(welcome ? { PINEVIM_WELCOME: "1" } : {}),
      // Spawn-time view snapshot for the in-pane header (resumed workspaces
      // start in their persisted mode); live updates arrive via intents.
      PINEVIM_IDE: state.mode === "CHAT_ONLY" ? "0" : "1",
      // Tier 2 #4/#6: durable state dir for the run index, plus the session
      // cost ceiling (USD). Unset budget keys stay absent => disabled.
      PINEVIM_STATE_DIR: facts.storeDirectory,
      ...(config.ui.budget?.warnAt !== undefined
        ? { PINEVIM_BUDGET_WARN: String(config.ui.budget.warnAt) }
        : {}),
      ...(config.ui.budget?.stopAt !== undefined
        ? { PINEVIM_BUDGET_STOP: String(config.ui.budget.stopAt) }
        : {}),
    };
    return env;
  }

  /** Show a help/status/timeline/insights popup; falls back to a toast. */
  async showPanel(
    kind: "help" | "status" | "timeline" | "insights",
    facts: ViewFacts,
  ): Promise<void> {
    const ascii = facts.config.ui.glyphs === "ascii";
    try {
      if (kind === "insights") {
        const snapshot = readInsights(facts.storeDirectory, 30);
        await this.tmux.popup(
          insightsPanelLines(
            {
              prefix: facts.config.prefix,
              snapshot,
              days: 30,
            },
            ascii,
          ),
          70,
          process.execPath,
          this.helperPath,
        );
      } else if (kind === "timeline") {
        await this.tmux.popup(
          timelinePanelLines(
            {
              prefix: facts.config.prefix,
              busyNow: facts.state.busy,
              history: facts.timeline,
            },
            ascii,
          ),
          70,
          process.execPath,
          this.helperPath,
        );
      } else if (kind === "help") {
        await this.tmux.popup(
          helpPanelLines(facts.config.prefix, ascii),
          70,
          process.execPath,
          this.helperPath,
        );
      } else {
        const st = facts.state;
        const editorNote =
          st.editor && !st.editor.alive ? recoveryCopy("EDITOR") : null;
        const themes = (facts.themesCopied ? "copied" : "not copied") as
          "copied" | "not copied";
        await this.tmux.popup(
          statusPanelLines(
            st,
            {
              workspace: facts.metadata.display,
              session: st.sessionId,
              bridge: st.bridge,
              slash: facts.slash,
              versions: facts.metadata.versions,
              editorNote,
              prefix: facts.config.prefix,
              telemetry: st.bridge ? facts.telemetry : null,
              themes,
            },
            ascii,
          ),
          70,
          process.execPath,
          this.helperPath,
        );
      }
    } catch {
      // Popup unavailable (older tmux, no client): keep the legacy toast path.
      const legacy =
        kind === "help"
          ? `${facts.config.prefix} then i IDE, c chat, a hide/show, Tab focus, arrows width, r retry, q quit, ? help`
          : this.status(facts);
      await this.tmux.notifyBranded(legacy, "info");
    }
  }
}
