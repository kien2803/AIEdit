import React, { useRef, useState } from "react";
import type { Op } from "@aiedit/core";
import { ticks, validateOps } from "@aiedit/core";
import { parsePromptSmart } from "./llm.js";
import { useEditor } from "./store.js";
import { Icon } from "./icons.jsx";

/**
 * Unified AI panel — one chat surface for the whole assistant.
 * Assist: prompts become quick ops with an Apply button.
 * Autopilot: a message is the goal — the agent makes the whole video and the
 * run (status, plan, tools, review, log) streams into the chat as a message.
 * Manual disables AI entirely.
 */

interface Msg {
  role: "user" | "ai";
  text: string;
  ops?: Op[];
  label?: string;
  applied?: boolean;
  /** validation failures — ops are never applied when set */
  invalid?: string[];
}

const KIND_CLASS: Record<string, string> = {
  status: "i-status", tool: "i-tool", plan: "i-plan", ops: "i-ops",
  review: "i-review", decision: "i-decision", note: "i-note",
};

export function AgentPanel(): React.ReactElement {
  const [msgs, setMsgs] = useState<Msg[]>([{
    role: "ai",
    text: "Hi! I'm the edit assistant. Assist mode: quick edits — \"text Hello\", \"speed 2\", \"split\", \"cut silences\". Autopilot: describe the video you want and I'll make it.",
  }]);
  const [input, setInput] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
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
  const dispatch = useEditor((s) => s.dispatch);
  const skillPacks = useEditor((s) => s.skillPacks);
  const activeSkillPackId = useEditor((s) => s.activeSkillPackId);
  const setActiveSkillPack = useEditor((s) => s.setActiveSkillPack);
  const importSkillPack = useEditor((s) => s.importSkillPack);
  const exportSkillPack = useEditor((s) => s.exportSkillPack);
  const packFileRef = useRef<HTMLInputElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const running = busy && run && run.status !== "paused";
  const paused = run?.status === "paused";

  const scrollDown = () =>
    setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 30);

  const runAction = (action: string, text: string) => {
    const s = useEditor.getState();
    switch (action) {
      case "split": s.splitAtPlayhead(); break;
      case "deleteSelected": s.deleteSelected(); break;
      case "cutSilences": s.cutSilences(s.selection[0]!); break;
      case "introScene": s.addIntroScene(); break;
      case "motionGraphic": s.addMotionGraphicScene(); break;
      case "promoVideo": s.addPromoVideo(); break;
      case "sceneClip": s.addSceneClip(); break;
      case "motionBrief": void s.runMotionBrief(text); break;
      case "undo": s.undo(); break;
      case "redo": s.redo(); break;
      case "togglePlay": s.togglePlay(); break;
      case "exportVideo": void s.exportVideo(); break;
    }
  };

  const send = (via: "chat" | "motion" = "chat") => {
    const text = input.trim();
    if (!text || chatBusy || busy || mode === "manual") return;
    setInput("");
    setMsgs((m) => [...m, { role: "user", text }]);
    scrollDown();

    // autopilot: the message IS the goal — the agent takes over the edit.
    if (mode === "autopilot" || via === "motion") {
      void (via === "motion" ? runMotionBrief(text) : runAgent(text));
      return;
    }

    // assist: parse → reply + suggested ops the user applies explicitly.
    setChatBusy(true);
    const s = useEditor.getState();
    void parsePromptSmart(text, { project: s.project, playhead: s.playhead, selection: s.selection }, llm)
      .then((parsed) => {
        // never trust model output: whitelist + shape + refs + dry-run
        const check = parsed.ops
          ? validateOps(useEditor.getState().project, parsed.ops)
          : { ok: true, issues: [] };
        setMsgs((m) => [
          ...m,
          {
            role: "ai",
            text: check.ok
              ? parsed.reply
              : `${parsed.reply}\n\nGenerated ops rejected by validation:\n${check.issues.slice(0, 4).map((i) => `- ${i.op}: ${i.message}`).join("\n")}`,
            ...(parsed.ops && check.ok ? { ops: parsed.ops, label: parsed.label } : {}),
            ...(!check.ok ? { invalid: check.issues.map((i) => `${i.op}: ${i.message}`) } : {}),
          },
        ]);
        if (parsed.action) runAction(parsed.action, text);
      })
      .finally(() => {
        setChatBusy(false);
        scrollDown();
      });
  };

  const apply = (i: number) => {
    const msg = msgs[i]!;
    if (!msg.ops || msg.applied) return;
    // re-validate against current state — the project may have changed
    const check = validateOps(useEditor.getState().project, msg.ops);
    if (!check.ok) {
      setMsgs((m) => m.map((x, j) => (j === i
        ? { ...x, invalid: check.issues.map((e) => `${e.op}: ${e.message}`), text: `${x.text}\n\nOps no longer valid: ${check.issues[0]!.message}` }
        : x)));
      return;
    }
    dispatch(msg.ops, msg.label ?? "ai prompt");
    setMsgs((m) => m.map((x, j) => (j === i ? { ...x, applied: true } : x)));
  };

  return (
    <div className="cp-root">
      <div className="ag-top">
        <div className="ag-modes">
          {(["manual", "assist", "autopilot"] as const).map((m) => (
            <button key={m} className={mode === m ? "active" : ""} onClick={() => setAgentMode(m)}>
              {m === "manual" ? "Manual" : m === "assist" ? "Assist" : "Autopilot"}
            </button>
          ))}
        </div>
        <div className="ag-packs">
          <select
            value={activeSkillPackId ?? ""}
            onChange={(e) => setActiveSkillPack(e.target.value || null)}
            title="Skill pack steers the Director: palette, type, transitions, pacing, allowed skills"
          >
            <option value="">No skill pack</option>
            {skillPacks.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button onClick={() => packFileRef.current?.click()} title="Import a .skillpack.json">Import</button>
          {activeSkillPackId && (
            <button
              title="Download the active pack as JSON"
              onClick={() => {
                const json = exportSkillPack(activeSkillPackId);
                if (!json) return;
                const a = document.createElement("a");
                a.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
                a.download = `${activeSkillPackId}.skillpack.json`;
                a.click();
                URL.revokeObjectURL(a.href);
              }}
            >Export</button>
          )}
          <input
            ref={packFileRef} type="file" accept=".json,application/json" hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              void f.text().then((text) => {
                const err = importSkillPack(text);
                setMsgs((m) => [...m, {
                  role: "ai",
                  text: err ? `Skill pack rejected: ${err}` : `Skill pack "${f.name}" installed and selected.`,
                }]);
                scrollDown();
              });
            }}
          />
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
      </div>

      <div className="cp-msgs">
        {msgs.map((m, i) => (
          <div key={i} className={`cp-msg ${m.role}`}>
            <div>{m.text}</div>
            {m.invalid && <div className="cp-invalid">{m.invalid.slice(0, 3).join("; ")}</div>}
            {m.ops && (
              <button className="cp-apply" disabled={m.applied} onClick={() => apply(i)}>
                {m.applied ? "Applied" : `Apply (${m.ops.length} ops)`}
              </button>
            )}
          </div>
        ))}

        {run && (
          <div className="cp-msg ai ag-run-msg">
            <div className={`ag-status st-${run.status}`}>
              {run.kind === "motion" ? "Motion · " : "Agent · "}
              {run.status.replace(/_/g, " ")}
              {run.iterations > 0 && <span className="ag-dim">, revision {run.iterations}</span>}
              <span className="ag-run-controls">
                {running && <button onClick={pauseAgent}>Pause</button>}
                {paused && <button onClick={resumeAgent}>Resume</button>}
                {busy && <button onClick={cancelAgent}>Cancel</button>}
              </span>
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
        <div ref={bottomRef} />
      </div>

      <div className="cp-input">
        <input
          value={input}
          disabled={chatBusy || busy || mode === "manual"}
          placeholder={
            mode === "manual" ? "Manual mode: AI is off"
              : busy ? "Agent working…"
              : chatBusy ? "Thinking…"
              : mode === "autopilot" ? "Describe the video you want…"
              : llm.apiKey ? "Prompt… (LLM)" : "Prompt… (rules)"
          }
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && send()}
        />
        {mode === "autopilot" && (
          <button
            onClick={() => send("motion")}
            disabled={busy || !input.trim()}
            title="Creative pipeline: brief → motion blueprint → scenes → artistic critique"
          >Motion</button>
        )}
        {!busy && mode !== "manual" && (
          <button onClick={() => saveSnapshot("")} title="Save a named restore point"><Icon name="camera" /></button>
        )}
        <button onClick={() => send()} disabled={chatBusy || busy || mode === "manual" || !input.trim()}>
          {chatBusy || busy ? "…" : "➤"}
        </button>
      </div>
    </div>
  );
}
