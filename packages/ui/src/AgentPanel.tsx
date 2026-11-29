import React, { useState } from "react";
import { ticks } from "@aiedit/core";
import { useEditor } from "./store.js";
import { Icon } from "./icons.jsx";

/**
 * Agent Workspace — goal input, mode, live run progress, tool history,
 * plan + review results. Manual mode disables the agent entirely.
 */

const KIND_CLASS: Record<string, string> = {
  status: "i-status", tool: "i-tool", plan: "i-plan", ops: "i-ops",
  review: "i-review", decision: "i-decision", note: "i-note",
};

export function AgentPanel(): React.ReactElement {
  const [goal, setGoal] = useState("");
  const mode = useEditor((s) => s.agentMode);
  const run = useEditor((s) => s.agentRun);
  const busy = useEditor((s) => s.agentBusy);
  const setAgentMode = useEditor((s) => s.setAgentMode);
  const runAgent = useEditor((s) => s.runAgent);
  const runMotionBrief = useEditor((s) => s.runMotionBrief);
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
          ? "Manual mode: agent is off. Switch to Assist or Autopilot."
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
        <button
          className="ag-run"
          disabled={busy || mode === "manual" || !goal.trim()}
          title="Creative pipeline: brief → motion blueprint → scenes → artistic critique"
          onClick={() => void runMotionBrief(goal)}
        >
          {busy ? "Working…" : "Motion"}
        </button>
        {running && <button onClick={pauseAgent}>Pause</button>}
        {paused && <button onClick={resumeAgent}>Resume</button>}
        {canCancel && <button onClick={cancelAgent}>Cancel</button>}
        {!busy && (
          <button onClick={() => saveSnapshot("")} title="Save a named restore point"><Icon name="camera" />Save</button>
        )}
      </div>
      {snapshots.length > 0 && !busy && (
        <details className="ag-block">
          <summary>Versions ({snapshots.length})</summary>
          {snapshots.map((s) => (
            <div key={s.id} className="ag-seg">
              <span className="ag-dim">{new Date(s.at).toLocaleTimeString()} </span>
              {s.label}
              <button onClick={() => restoreSnapshot(s.id)} title="Roll back to this point">Restore</button>
              <button onClick={() => deleteSnapshot(s.id)} title="Delete">×</button>
            </div>
          ))}
        </details>
      )}
      {!llm.apiKey && mode !== "manual" && (
        <div className="ag-note">No LLM key: using deterministic planner (set a key in settings for LLM planning).</div>
      )}

      {run && (
        <div className="ag-run-view">
          <div className={`ag-status st-${run.status}`}>
            {run.status.replace(/_/g, " ")}
            {run.iterations > 0 && <span className="ag-dim">, revision {run.iterations}</span>}
          </div>

          {run.blueprint && (
            <details className="ag-block" open={run.status === "planning"}>
              <summary>Blueprint: {run.blueprint.scenes.length} scenes, {run.blueprint.mood.join(", ") || run.blueprint.style}</summary>
              <div className="ag-plan-rationale">{run.blueprint.concept}</div>
              <div className="ag-plan-rationale">{run.blueprint.rationale}</div>
              {run.blueprint.scenes.map((s, i) => (
                <div key={i} className="ag-seg">
                  <b>{s.role}</b> {s.skillId} <span className="ag-dim">{ticks.toSeconds(s.durationTicks).toFixed(1)}s</span>
                </div>
              ))}
            </details>
          )}

          {run.plan && (
            <details className="ag-block" open={run.status === "planning"}>
              <summary>Plan: {run.plan.segments.length} segments, {ticks.toSeconds(run.plan.segments.reduce((a, s) => a + s.sourceOut - s.sourceIn, 0)).toFixed(1)}s, {run.plan.captions.length} captions</summary>
              <div className="ag-plan-rationale">{run.plan.rationale}</div>
              {run.plan.segments.map((s, i) => (
                <div key={i} className="ag-seg">
                  <b>{s.purpose}</b> {ticks.toSeconds(s.sourceIn).toFixed(1)} to {ticks.toSeconds(s.sourceOut).toFixed(1)}s
                  {s.note && <span className="ag-dim"> ({s.note})</span>}
                </div>
              ))}
            </details>
          )}

          {run.toolCalls.length > 0 && (
            <details className="ag-block">
              <summary>Tools ({run.toolCalls.length})</summary>
              {run.toolCalls.map((c, i) => (
                <div key={i} className={`ag-tool ${c.ok ? "" : "bad"}`}>
                  <Icon name={c.ok ? "check" : "cross"} size={11} /> {c.tool} <span className="ag-dim">{c.resultSummary}, {c.durationMs}ms</span>
                </div>
              ))}
            </details>
          )}

          {run.review && (
            <div className="ag-block">
              <div className="ag-review-head">
                Review: {run.review.ok ? "clean" : `${run.review.issues.length} issue(s)`}
                <span className="ag-dim"> ({run.review.inspected.renderedFrames} frames inspected)</span>
              </div>
              {run.review.issues.map((i, k) => (
                <div key={k} className={`ag-issue ${i.severity}`}><Icon name={i.severity === "error" ? "cross" : "warn"} size={11} /> {i.message}</div>
              ))}
            </div>
          )}

          {run.error && <div className="ag-error">{run.error}</div>}

          <div className="ag-log">
            {run.history.map((e, i) => (
              <div key={i} className="ag-log-line">
                <span className={`ag-log-icon ${KIND_CLASS[e.kind] ?? ""}`} />
                <span className="ag-dim">{new Date(e.at).toLocaleTimeString()}</span> {e.message}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
