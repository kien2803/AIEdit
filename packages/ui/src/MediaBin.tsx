import React, { useRef } from "react";
import { ticks } from "@aiedit/core";
import { useEditor } from "./store.js";
import { TemplatesPanel } from "./TemplatesPanel.jsx";
import { Icon } from "./icons.jsx";

export function MediaBin(): React.ReactElement {
  const project = useEditor((s) => s.project);
  const importFiles = useEditor((s) => s.importFiles);
  const addToTimeline = useEditor((s) => s.addToTimeline);
  const removeAsset = useEditor((s) => s.removeAsset);
  const missingAssets = useEditor((s) => s.missingAssets);
  const thumbs = useEditor((s) => s.thumbs);
  const analysis = useEditor((s) => s.analysis);
  const runAnalysis = useEditor((s) => s.runAnalysis);
  const dispatch = useEditor((s) => s.dispatch);
  const inputRef = useRef<HTMLInputElement>(null);
  const proxyRef = useRef<HTMLInputElement>(null);
  const proxyTarget = useRef<string | null>(null);

  const assets = Object.values(project.assets);

  return (
    <div className="mb-root">
      <div className="mb-head">
        <span>Media</span>
        <button onClick={() => inputRef.current?.click()}><Icon name="import" />Import</button>
        <input
          ref={inputRef} type="file" multiple hidden
          accept="video/*,audio/*,image/*"
          onChange={(e) => { if (e.target.files) void importFiles(e.target.files); e.target.value = ""; }}
        />
        <input
          ref={proxyRef} type="file" hidden accept="video/*"
          onChange={(e) => {
            const f = e.target.files?.[0];
            const id = proxyTarget.current;
            if (f && id) {
              dispatch([{ type: "asset.set", assetId: id, patch: { proxyUrl: URL.createObjectURL(f) } }], "set proxy");
            }
            e.target.value = "";
          }}
        />
      </div>
      <div className="mb-list" style={{ flex: "0 0 55%" }}>
        {assets.length === 0 && <div className="mb-empty">Import media to start</div>}
        {assets.map((a) => (
          <div
            key={a.id}
            className="mb-item"
            onDoubleClick={() => addToTimeline(a.id)}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData("aiedit/asset", a.id);
              e.dataTransfer.effectAllowed = "copy";
            }}
          >
            {thumbs[a.id]
              ? <img className="mb-thumb" src={thumbs[a.id]} alt="" draggable={false} />
              : <span className={`mb-kind kind-${a.kind}`}>{a.kind[0]!.toUpperCase()}</span>}
            <span className="mb-name" title={a.name}>
              {a.name}
              {missingAssets.includes(a.id) && <span className="mb-missing" title="Media file not found locally, re-import it"><Icon name="warn" size={10} /> missing</span>}
            </span>
            <span className="mb-dur">{a.durationTicks !== undefined ? `${ticks.toSeconds(a.durationTicks).toFixed(1)}s` : ""}</span>
            {(() => {
              const st = analysis[a.id]?.status;
              return st
                ? <span
                    className={`mb-ana st-${st}`}
                    title={analysis[a.id]!.errors.map((e) => `${e.stage}: ${e.message}`).join("\n") || st}
                    onClick={(e) => { e.stopPropagation(); if (st === "failed" || st === "partially_completed") void runAnalysis(a.id); }}
                  >{st === "completed" ? <Icon name="check" size={10} /> : st === "analyzing" ? "…" : st === "pending" ? "·" : "!"}</span>
                : null;
            })()}
            {a.kind === "video" && (
              <button
                className={a.proxyUrl ? "active" : ""}
                title={a.proxyUrl ? "Proxy attached (preview only) — click to remove" : "Attach a lightweight proxy file for preview"}
                onClick={(e) => {
                  e.stopPropagation();
                  if (a.proxyUrl) {
                    dispatch([{ type: "asset.set", assetId: a.id, patch: { proxyUrl: null } }], "clear proxy");
                  } else {
                    proxyTarget.current = a.id;
                    proxyRef.current?.click();
                  }
                }}
              >P</button>
            )}
            <button onClick={() => addToTimeline(a.id)} title="Add to timeline">+</button>
            <button onClick={() => removeAsset(a.id)} title="Remove asset">×</button>
          </div>
        ))}
      </div>
      <TemplatesPanel />
    </div>
  );
}
