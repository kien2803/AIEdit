import { ticks } from "@aiedit/core";
import type { PreferenceEvent, PreferenceProfile } from "./types.js";
import type { MotionDesignBlueprint } from "../blueprint/types.js";

/**
 * CreativeMemory — append-only preference log + derived profile.
 * Honest by construction: the profile is a pure function of recorded
 * events, so anything it "knows" can be traced to a stored signal.
 */

const EMPTY_PROFILE: PreferenceProfile = {
  accentBias: [], moodBias: {}, prefersSprings: null, avgSceneSec: null,
  pinnedReferenceIds: [], fontSizeBias: null, textColorBias: null, eventCount: 0,
};

export class CreativeMemory {
  private events: PreferenceEvent[] = [];

  record(e: PreferenceEvent): void {
    this.events.push(e);
  }

  list(): readonly PreferenceEvent[] { return this.events; }
  get size(): number { return this.events.length; }

  reset(): void { this.events = []; }

  /** Remove a single recorded event by index (user curation). */
  removeAt(index: number): void { this.events.splice(index, 1); }

  accepts(): MotionDesignBlueprint[] {
    return this.events
      .filter((e): e is Extract<PreferenceEvent, { type: "accept" }> => e.type === "accept")
      .map((e) => e.blueprint);
  }

  /** Recompute the taste profile from the event log. */
  profile(): PreferenceProfile {
    const p: PreferenceProfile = { ...EMPTY_PROFILE, moodBias: {}, accentBias: [], pinnedReferenceIds: [] };
    p.eventCount = this.events.length;

    const accents = new Map<string, number>();
    let springScenes = 0, otherScenes = 0, totalSceneTicks = 0, sceneCount = 0;
    const accepted = new Set<MotionDesignBlueprint>();
    const rejected = new Set<MotionDesignBlueprint>();
    for (const e of this.events) {
      if (e.type === "accept") accepted.add(e.blueprint);
      if (e.type === "reject" && e.blueprint) rejected.add(e.blueprint);
    }
    const net = [...accepted].filter((b) => !rejected.has(b));

    for (const b of net) {
      accents.set(b.palette.accent, (accents.get(b.palette.accent) ?? 0) + 1);
      for (const m of b.mood) p.moodBias[m] = (p.moodBias[m] ?? 0) + 1;
      for (const s of b.scenes) {
        sceneCount++;
        totalSceneTicks += s.durationTicks;
        const fid = s.skillId;
        if (fid === "logo-reveal" || fid === "particle-burst") springScenes++;
        else otherScenes++;
      }
    }
    p.accentBias = [...accents.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
    if (springScenes + otherScenes >= 3) {
      p.prefersSprings = springScenes > (springScenes + otherScenes) * 0.5;
    }
    p.avgSceneSec = sceneCount ? +(ticks.toSeconds(totalSceneTicks / sceneCount)).toFixed(2) : null;

    for (const e of this.events) {
      if (e.type === "reference-pin" && !p.pinnedReferenceIds.includes(e.referenceId)) {
        p.pinnedReferenceIds.push(e.referenceId);
      }
      if (e.type === "param-override") {
        const fs = e.patch["fontSize"];
        if (typeof fs === "number") p.fontSizeBias = fs;
        const col = e.patch["color"];
        if (typeof col === "string") p.textColorBias = col;
      }
    }
    return p;
  }

  serialize(): string {
    return JSON.stringify({ version: 1, events: this.events });
  }

  static deserialize(json: string): CreativeMemory {
    const m = new CreativeMemory();
    try {
      const data = JSON.parse(json) as { events?: PreferenceEvent[] };
      for (const e of data.events ?? []) m.record(e);
    } catch { /* corrupt payload → empty memory */ }
    return m;
  }
}
