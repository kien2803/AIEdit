import React, { useEffect, useRef } from "react";
import { PreviewPlayer } from "@aiedit/engine";
import { formatTimecode, timelineEnd } from "@aiedit/core";
import { useEditor } from "./store.js";
import { SceneOverlay } from "./SceneOverlay.jsx";
import { Icon } from "./icons.jsx";

export function Preview(): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playerRef = useRef<PreviewPlayer | null>(null);
  const project = useEditor((s) => s.project);
  const playhead = useEditor((s) => s.playhead);
  const seek = useEditor((s) => s.seek);
  const setPlayer = useEditor((s) => s.setPlayer);
  const togglePlay = useEditor((s) => s.togglePlay);
  const player = useEditor((s) => s.player);

  const [engineErr, setEngineErr] = React.useState<string | null>(null);
  useEffect(() => {
    try {
      const p = new PreviewPlayer(canvasRef.current!, useEditor.getState().project);
      playerRef.current = p;
      setPlayer(p);
      const off = p.onTick((t) => useEditor.setState({ playhead: t }));
      return () => { off(); p.dispose(); setPlayer(null); };
    } catch (e) {
      setEngineErr(e instanceof Error ? e.message : String(e));
      return undefined;
    }
  }, [setPlayer]);

  useEffect(() => { playerRef.current?.setProject(project); }, [project]);

  const playing = player?.playing ?? false;

  return (
    <div className="pv-root">
      <div className="pv-stage">
        <canvas ref={canvasRef} className="pv-canvas" aria-label="Video preview" />
        {engineErr && <div className="pv-err">Preview engine: {engineErr}</div>}
        <SceneOverlay />
      </div>
      <div className="pv-transport">
        <button onClick={() => seek(0)} title="Start" aria-label="Go to start"><Icon name="skipBack" /></button>
        <button onClick={togglePlay} title="Play/Pause (Space)" aria-label={playing ? "Pause" : "Play"}><Icon name={playing ? "pause" : "play"} /></button>
        <button onClick={() => seek(timelineEnd(project))} title="End" aria-label="Go to end"><Icon name="skipFwd" /></button>
        <span className="pv-tc">{formatTimecode(playhead, project.settings.fps)}</span>
      </div>
    </div>
  );
}
