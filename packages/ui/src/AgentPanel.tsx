import React, { useState } from "react";
import { ticks } from "@aiedit/core";
import { useEditor } from "./store.js";

/**
 * Agent Workspace — goal input, mode, live run progress, tool history,
 * plan + review results. Manual mode disables the agent entirely.
 */

const KIND_ICON: Record<string, string> = {
  status: "◉", tool: "⚙", plan: "✎", ops: "▣", review: "🔍",
  decision: "⚖", note: "·",
};
const STATUS_COLOR: Record<string, string> = {
  analyzing: "#5ac8fa", planning: "#5ac8fa", validating_plan: "#5ac8fa",
  executing: "#ffd60a", reviewing: "#bf5af2", revising: "#ff9f0a",
  completed: "#30d158", failed: "#ff453a", cancelled: "#8e8e93",
  paused: "#8e8e93", needs_user_input: "#ffd60a", idle: "#8e8e93",
};

export function AgentPanel(): React.ReactElement {
  const [goal, setGoal] = useState("");
  const mode = useEditor((s) => s.agentMode);
  const run = useEditor((s) => s.agentRun);
  const busy = useEditor((s) => s.agentBusy);
  const setAgentMode = useEditor((s) => s.setAgentMode);
  const runAgent = useEditor((s) => s.runAgent);
  const pauseAgent = useEditor((s) => s.pauseAgent);
  const snapshots = useEditor((s) => s.snapshots);
  const restoreSnapshot = useEditor((s) => s.restoreSnapshot);
  const saveSnapshot = useEditor((s) => s.saveSnapshot);
  const deleteSnapshot = useEditor((s) => s.deleteSnapshot);
  const resumeAgent = useEditor((s) => s.resumeAgent);
  const cancelAgent = useEditor((s) => s.cancelAgent);
  const llm = useEditor((s) => s.llm);

  const running = busy && run && run.status !== "paused";
  const paused = run?.status === "paused";
  const canCancel = busy;

  return (
    <div className="ag-root">
      <div className="ag-modes">
        {(["manual", "assist", "autopilot"] as const).map((m) => (
          <button key={m} className={mode === m ? "active" : ""} onClick={() => setAgentMode(m)}>
            {m === "manual" ? "Manual" : m === "assist" ? "Assist" : "Autopilot"}
          </button>
        ))}
      </div>

      <textarea
        className="ag-goal"
        rows={3}
        placeholder={mode === "manual"
          ? "Manual mode — agent is off. Switch to Assist or Autopilot."
          : 'Describe the video you want: "a 45s vertical TikTok from my footage, dynamic, captions"'}
        value={goal}
        onChange={(e) => setGoal(e.target.value)}
        disabled={busy}
      />
      <div className="ag-row">
        <button
          className="ag-run"
          disabled={busy || mode === "manual" || !goal.trim()}
          onClick={() => void runAgent(goal)}
        >
          {busy ? "Working…" : "Run agent"}
        </button>
        {running && <button onClick={pauseAgent}>Pause</button>}
        {paused && <button onClick={resumeAgent}>Resume</button>}
        {canCancel && <button onClick={cancelAgent}>Cancel</button>}
        {!busy && (
          <button onClick={() => saveSnapshot("")} title="Save a named restore point">📸 Save</button>
        )}
      </div>
      {snapshots.length > 0 && !busy && (
        <details className="ag-block">
          <summary>Versions — {snapshots.length}</summary>
          {snapshots.map((s) => (
            <div key={s.id} className="ag-seg">
              <span className="ag-dim">{new Date(s.at).toLocaleTimeString()} </span>
              {s.label}
              <button onClick={() => restoreSnapshot(s.id)} title="Roll back to this point">↩</button>
              <button onClick={() => deleteSnapshot(s.id)} title="Delete">×</button>
            </div>
          ))}
        </details>
      )}
      {!llm.apiKey && mode !== "manual" && (
        <div className="ag-note">No LLM key — using deterministic planner (configure key in ⚙ for LLM planning).</div>
      )}

      {run && (
        <div className="ag-run-view">
          <div className="ag-status" style={{ color: STATUS_COLOR[run.status] ?? "#8e8e93" }}>
            ● {run.status.replace(/_/g, " ")}
            {run.iterations > 0 && <span className="ag-dim"> · revision {run.iterations}</span>}
          </div>

          {run.plan && (
            <details className="ag-block" open={run.status === "planning"}>
              <summary>Plan — {run.plan.segments.length} segments, {ticks.toSeconds(run.plan.segments.reduce((a, s) => a + s.sourceOut - s.sourceIn, 0)).toFixed(1)}s, {run.plan.captions.length} captions</summary>
              <div className="ag-plan-rationale">{run.plan.rationale}</div>
              {run.plan.segments.map((s, i) => (
                <div key={i} className="ag-seg">
                  <b>{s.purpose}</b> {ticks.toSeconds(s.sourceIn).toFixed(1)}–{ticks.toSeconds(s.sourceOut).toFixed(1)}s
                  {s.note && <span className="ag-dim"> — {s.note}</span>}
                </div>
              ))}
            </details>
          )}

          {run.toolCalls.length > 0 && (
            <details className="ag-block">
              <summary>Tools ({run.toolCalls.length})</summary>
              {run.toolCalls.map((c, i) => (
                <div key={i} className={`ag-tool ${c.ok ? "" : "bad"}`}>
                  {c.ok ? "✓" : "✗"} {c.tool} <span className="ag-dim">{c.resultSummary} · {c.durationMs}ms</span>
                </div>
              ))}
            </details>
          )}

          {run.review && (
            <div className="ag-block">
              <div className="ag-review-head">
                Review {run.review.ok ? "— clean" : `— ${run.review.issues.length} issue(s)`}
                <span className="ag-dim"> ({run.review.inspected.renderedFrames} frames inspected)</span>
              </div>
              {run.review.issues.map((i, k) => (
                <div key={k} className={`ag-issue ${i.severity}`}>{i.severity === "error" ? "✗" : "⚠"} {i.message}</div>
              ))}
            </div>
          )}

          {run.error && <div className="ag-error">{run.error}</div>}

          <div className="ag-log">
            {run.history.map((e, i) => (
              <div key={i} className="ag-log-line">
                <span className="ag-log-icon">{KIND_ICON[e.kind] ?? "·"}</span>
                <span className="ag-dim">{new Date(e.at).toLocaleTimeString()}</span> {e.message}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
