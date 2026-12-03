import React, { useEffect } from "react";
import { AgentPanel, AssetsPanel, ErrorBoundary, Icon, Inspector, MediaBin, Preview, ProposalsBar, SettingsDialog, Timeline, useEditor } from "@aiedit/ui";

function RightPanel(): React.ReactElement {
  const [tab, setTab] = React.useState<"agent" | "inspector" | "assets">("agent");
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div className="right-tabs">
        <button className={tab === "agent" ? "active" : ""} onClick={() => setTab("agent")}>AI</button>
        <button className={tab === "assets" ? "active" : ""} onClick={() => setTab("assets")}>Assets</button>
        <button className={tab === "inspector" ? "active" : ""} onClick={() => setTab("inspector")}>Inspector</button>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        {tab === "agent" ? <AgentPanel /> : tab === "assets" ? <AssetsPanel /> : <Inspector />}
      </div>
    </div>
  );
}

export function App(): React.ReactElement {
  useEffect(() => {
    void useEditor.getState().restoreSession().then(async () => {
      // ?demo=promo seeds the built-in app-promo scenes for a one-link demo.
      if (new URLSearchParams(location.search).get("demo") === "promo"
        && useEditor.getState().project.tracks.every((t) => t.clips.length === 0)) {
        useEditor.getState().addPromoVideo();
      }
      // ?open=<url> fetches + loads a project file (e.g. /gen/omnicast.aiedit.json)
      const open = new URLSearchParams(location.search).get("open");
      if (open) {
        try {
          const res = await fetch(open);
          if (res.ok) {
            const f = new File([await res.blob()], "project.aiedit.json", { type: "application/json" });
            await useEditor.getState().loadProject(f);
          }
        } catch { /* unreachable project url — stay on current session */ }
      }
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useEditor.getState();
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;

      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key === "z" && !e.shiftKey) { e.preventDefault(); s.undo(); return; }
      if (mod && (e.key === "Z" || e.key === "y")) { e.preventDefault(); s.redo(); return; }
      if (mod && e.key === "c") { e.preventDefault(); s.copySelection(); return; }
      if (mod && e.key === "v") { e.preventDefault(); s.paste(); return; }
      if (mod && e.key === "d") { e.preventDefault(); s.duplicateSelection(); return; }
      if (mod && e.key === "l" && !e.shiftKey) { e.preventDefault(); s.linkSelection(); return; }
      if (mod && e.key === "L" && e.shiftKey) { e.preventDefault(); s.unlinkSelection(); return; }
      // precision edits: Alt+,. slip · Ctrl+,. slide · Shift+,. (</>) roll joint after clip
      if (e.key === "," || e.key === "." || e.key === "<" || e.key === ">") {
        const dt = e.key === "," || e.key === "<" ? -3000 : 3000;
        if (e.altKey) { e.preventDefault(); s.slipSelection(dt); return; }
        if (mod) { e.preventDefault(); s.slideSelection(dt); return; }
        if (e.shiftKey) { e.preventDefault(); s.rollSelection(dt); return; }
      }
      switch (e.key) {
        case " ": e.preventDefault(); s.togglePlay(); break;
        case "Delete": case "Backspace": s.deleteSelected(e.shiftKey); break;
        case "v": case "V": s.setTool("select"); break;
        case "b": case "B": s.setTool("blade"); break;
        case "s": case "S": s.splitAtPlayhead(); break;
        case "t": case "T": s.addTextClip(); break;
        case "m": s.addMarker(); break;
        case "M": s.removeNearestMarker(); break;
        case "ArrowLeft": s.seek(s.playhead - (e.shiftKey ? 90000 : 3000)); break;
        case "ArrowRight": s.seek(s.playhead + (e.shiftKey ? 90000 : 3000)); break;
        case ",": s.nudgeSelection(-3000); break;
        case ".": s.nudgeSelection(3000); break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const saveProject = useEditor((s) => s.saveProject);
  const setAspect = useEditor((s) => s.setAspect);
  const loadProject = useEditor((s) => s.loadProject);
  const exportSession = useEditor((s) => s.exportSession);
  const exportVideo = useEditor((s) => s.exportVideo);
  const exportProgress = useEditor((s) => s.exportProgress);
  const exportJobs = useEditor((s) => s.exportJobs);
  const clearExportJobs = useEditor((s) => s.clearExportJobs);
  const cancelExport = useEditor((s) => s.cancelExport);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);

  return (
    <ErrorBoundary>
    <div className="app">
      <div className="app-header">
        <span className="brand">AIedit</span>
        <button onClick={saveProject}>Save</button>
        <button onClick={() => fileRef.current?.click()}>Load</button>
        <input
          ref={fileRef} type="file" hidden accept=".json,application/json"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void loadProject(f);
            e.target.value = "";
          }}
        />
        <span className="spacer" />
        <select
          className="aspect-sel"
          title="Canvas aspect"
          defaultValue="16:9"
          onChange={(e) => {
            const [w, h] = e.target.value.split("x").map(Number);
            setAspect(w!, h!);
          }}
        >
          <option value="1920x1080">16:9</option>
          <option value="1080x1920">9:16</option>
          <option value="1080x1080">1:1</option>
          <option value="1080x1350">4:5</option>
        </select>
        <button onClick={() => setSettingsOpen(true)} title="AI settings" aria-label="AI settings"><Icon name="gear" /></button>
        <button onClick={exportSession} title="Export edit session log (training data)"><Icon name="log" />Log</button>
        <button className="btn-primary" onClick={() => void exportVideo()}>
          <Icon name="export" />{exportProgress === null ? "Export MP4" : `${(exportProgress * 100).toFixed(0)}%`}
        </button>
        {exportProgress !== null && (
          <button onClick={cancelExport} title="Cancel export" aria-label="Cancel export">×</button>
        )}
        {exportJobs.length > 0 && (
          <details className="export-queue">
            <summary title="Export queue">Queue ({exportJobs.length})</summary>
            <div className="export-queue-list">
              {exportJobs.map((j) => (
                <div key={j.id} className={`export-job st-${j.status}`}>
                  <span>{j.label}</span>
                  <span>
                    {j.status === "running" ? `${(j.progress * 100).toFixed(0)}%`
                      : j.status === "failed" ? (j.error ?? "failed")
                      : j.status}
                  </span>
                </div>
              ))}
              <button onClick={clearExportJobs} title="Clear finished jobs">Clear finished</button>
            </div>
          </details>
        )}
      </div>
      <div className="app-bin"><MediaBin /></div>
      <div className="app-preview"><Preview /></div>
      <div className="app-inspector"><RightPanel /></div>
      <div className="app-timeline"><ProposalsBar /><Timeline /></div>
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
    </div>
    </ErrorBoundary>
  );
}
