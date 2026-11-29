import type { KnowledgeEntry } from "./types.js";

/**
 * Curated motion-design knowledge. Each entry is written against AIEdit's
 * actual vocabulary (SceneElement kinds, EaseSpec, TextAnimator, transitions)
 * so the Director can turn knowledge into emit-able choices. Keep entries
 * factual — no invented references, no fake parameters.
 */
export const KNOWLEDGE_ENTRIES: KnowledgeEntry[] = [
  {
    id: "animation-principles",
    category: "animation-principles",
    concept: "The twelve animation principles",
    definition:
      "Disney's classical vocabulary: squash & stretch, anticipation, staging, straight-ahead vs pose-to-pose, follow-through & overlap, slow in & slow out, arcs, secondary action, timing, exaggeration, solid drawing, appeal.",
    why: "They are the reason motion reads as intentional rather than mechanical — viewers feel weight, intent and character through them.",
    when: "Every animated element; pick the 2-3 principles that serve the brief instead of applying all twelve at once.",
    whenNot: "Hard-cut brutalist or data-dense styles where snappiness and flatness ARE the point; applying personality motion to UI-state changes.",
    implementation: "Map to keyframe structure: anticipation = small counter-move key before the main move; squash & stretch = scaleX/scaleY traded at impact; arcs = x and y on different key rhythms; secondary action = a second element reacting after the primary lands.",
    keywords: ["animation", "principles", "squash", "stretch", "staging", "arcs", "appeal", "exaggeration", "disney"],
    relatedSkills: ["logo-reveal", "kinetic-type", "title-card"],
    examples: ["Buck studio idents", "School of Motion tutorials"],
    params: [
      { name: "anticipationTicks", range: "3000-12000", unit: "ticks" },
      { name: "squashAmount", range: "0.05-0.3", unit: "scale fraction" },
    ],
  },
  {
    id: "timing-spacing",
    category: "timing-spacing",
    concept: "Timing vs spacing",
    definition:
      "Timing = how many frames a move takes (weight, speed); spacing = how far the object travels between frames (acceleration, character). Same timing with different spacing reads completely differently.",
    why: "Timing communicates physics and emotion — a 0.3s settle feels snappy and confident, a 2s drift feels calm or heavy.",
    when: "Tune timing to the brief's energy word: 'snappy/punchy' ≤ 0.4s moves, 'elegant/premium' 0.6-1.2s, 'calm/documentary' ≥ 1s.",
    whenNot: "Don't uniform-ize: identical durations on every element reads robotic; stagger or layer rhythms instead.",
    implementation: "Timing is the tick gap between keyframes (Key.at); spacing emerges from ease choice — spring compresses spacing at the tail, hold makes spacing step discretely, linear makes it uniform.",
    keywords: ["timing", "spacing", "duration", "speed", "pace", "weight", "stagger", "snappy", "slow"],
    relatedSkills: ["kinetic-type", "title-card", "logo-reveal"],
    examples: ["Apple keynote reveals (slow settles)", "Vox explainers (snappy 0.3s moves)"],
    params: [
      { name: "moveDuration", range: "27000-108000", unit: "ticks" },
      { name: "stagger", range: "3000-27000", unit: "ticks per element" },
    ],
  },
  {
    id: "easing-curves",
    category: "easing-curves",
    concept: "Easing and animation curves",
    definition:
      "The acceleration profile of a move. Ease-out (fast start, slow end) for entrances, ease-in for exits, ease-in-out for moves that live on screen.",
    why: "Natural motion never moves linearly — linear reads as robotic or mechanical unless that IS the intent.",
    when: "Ease-out for elements entering frame; ease-in for elements leaving; a slight bezier overshoot curve for confident landings.",
    whenNot: "Never ease-in on entrances (slow start = arriving weak); avoid linear except scrolling/loops/machines.",
    implementation: "EaseSpec: 'bezier' {cx1,cy1,cx2,cy2} — ease-out ≈ (0,0,0.58,1) — 'spring' for overshoot, 'hold' for step cuts, 'linear' only for continuous drift/loops.",
    keywords: ["easing", "ease", "curve", "bezier", "ease-out", "ease-in", "acceleration", "deceleration", "smooth", "elegant"],
    relatedSkills: ["kinetic-type", "title-card", "logo-reveal", "lower-third"],
    examples: ["Google Material motion spec", "Apple ease-out UI transitions"],
    params: [
      { name: "easeOut", range: "bezier(0,0,0.58,1)", unit: "EaseSpec" },
      { name: "easeIn", range: "bezier(0.42,0,1,1)", unit: "EaseSpec" },
    ],
  },
  {
    id: "anticipation-followthrough",
    category: "anticipation-followthrough",
    concept: "Anticipation and follow-through",
    definition:
      "A small move opposite the main action before it (winding up), and parts continuing briefly after the main mass lands.",
    why: "Anticipation telegraphs the move so the eye is ready; follow-through keeps the landing from feeling frozen.",
    when: "Bold entrances, logo reveals, UI cards landing, any move the viewer must not miss.",
    whenNot: "Dense kinetic-type sequences (anticipation per word kills rhythm); micro-durations under 0.3s; serious/clinical tone.",
    implementation: "Add a key before the main key: 5-10% reverse on the same axis (e.g. scaleX 1→0.9→1.1→1). Follow-through = a second element (shadow, underline, particles) that keeps moving ~0.2s after the primary settles.",
    keywords: ["anticipation", "follow-through", "wind-up", "windup", "settle", "landing", "prepare"],
    relatedSkills: ["logo-reveal", "title-card"],
    examples: ["Pixar lamp bounce", "old-school cartoon wind-ups"],
    params: [
      { name: "anticipationAmount", range: "0.05-0.15", unit: "scale fraction" },
      { name: "followThroughDelay", range: "9000-27000", unit: "ticks" },
    ],
  },
  {
    id: "overshoot-spring",
    category: "overshoot-spring",
    concept: "Overshoot and spring motion",
    definition:
      "The element passes its target and settles back — a damped oscillation instead of a monotone approach.",
    why: "Overshoot reads as physical confidence and playfulness; it makes landings feel landed rather than faded.",
    when: "Logos, titles, icons, cards — anything meant to feel energetic, modern, or tactile.",
    whenNot: "Somber/editorial tone, legal/serious content, very small moves (<20px — overshoot is invisible or muddy).",
    implementation: "EaseSpec 'spring' {stiffness, damping}: stiffness ~80-200, damping 7-16 — lower damping = more bounce, higher = firmer. Normalized so the settle lands exactly on the target value.",
    keywords: ["overshoot", "spring", "bounce", "pop", "elastic", "settle", "stiffness", "damping", "playful"],
    relatedSkills: ["logo-reveal", "title-card", "lower-third"],
    examples: ["iOS icon spring pop", "Material FAB animations"],
    params: [
      { name: "stiffness", range: "20-300", unit: "spring" },
      { name: "damping", range: "2-20", unit: "spring" },
    ],
  },
  {
    id: "kinetic-typography",
    category: "kinetic-typography",
    concept: "Kinetic typography",
    definition:
      "Type that moves as the message — characters, words or lines animated per-unit: rising, fading, scaling, rotating, in sync with speech or music.",
    why: "Type-led motion graphics communicate before footage loads; per-unit animation creates rhythm and hierarchy at once.",
    when: "Titles, lyrics, quotes, UI labels, explainers — anywhere text must carry the message alone.",
    whenNot: "Long body text (per-char animation on paragraphs is unreadable); footage-heavy moments where text fights the picture.",
    implementation: "SceneTextElement.animators: selector 'chars'|'words', range [r0,r1] as fraction of element duration, animate {y, x, opacity, rotation, scaleX}. Stagger comes from the range span; layer a second animator for emphasis words.",
    keywords: ["kinetic", "typography", "type", "text", "reveal", "character", "per-char", "char", "word", "lyric", "title", "letters"],
    relatedSkills: ["kinetic-type", "title-card"],
    examples: ["Kinetic type reels (Studio Dumbar)", "Apple 'Designed by' sequences"],
    params: [
      { name: "animatorRange", range: "[0,0.2]-[0,0.6]", unit: "duration fraction" },
      { name: "charRise", range: "20-90", unit: "px" },
    ],
  },
  {
    id: "composition-hierarchy",
    category: "composition-hierarchy",
    concept: "Composition and visual hierarchy",
    definition:
      "What the eye reads first, second, third — controlled by scale, contrast, position, and the order elements animate in.",
    why: "A viewer decides what the frame is 'about' in ~200ms; hierarchy is how you answer it.",
    when: "Always — but decide deliberately: headline > subline > ornament is one reading order.",
    whenNot: "Never let two elements compete at the same visual weight unless the design is a deliberate duet.",
    implementation: "Draw order = element array order (0 = bottom). Animate the hierarchy leader first (biggest/brightest/central); supporters arrive 0.15-0.4s later. Use scale contrast ≥ 2:1 between primary and secondary text.",
    keywords: ["composition", "hierarchy", "layout", "order", "emphasis", "focus", "balance", "framing", "grid"],
    relatedSkills: ["title-card", "lower-third", "kinetic-type"],
    examples: ["Swiss poster grids", "Netflix title cards"],
    params: [
      { name: "hierarchyContrast", range: "2-6", unit: "font-size ratio" },
      { name: "leaderDelay", range: "13500-36000", unit: "ticks" },
    ],
  },
  {
    id: "typography-layout",
    category: "typography-layout",
    concept: "Typography and layout",
    definition:
      "Typeface selection, sizing, spacing, alignment and how text sits inside the frame's grid.",
    why: "Bad type placement breaks motion graphics faster than bad animation does.",
    when: "fontSize relative to canvas: headline ≈ height/8-12, subline ≈ height/16-20, caption ≥ height/26.",
    whenNot: "Don't center everything: left-aligned lists read better for features; centering is for hero statements only.",
    implementation: "TextStyle {fontFamily, fontSize, color, align}. align 'left' + transform x negative anchors off-center-left; compute sizes from project.settings.height so vertical formats stay readable.",
    keywords: ["typography", "font", "size", "layout", "align", "alignment", "caption", "readability", "margin"],
    relatedSkills: ["title-card", "lower-third", "kinetic-type"],
    examples: ["The Grid (Müller-Brockmann)", "NYT motion typography"],
    params: [
      { name: "headlineSize", range: "height/12-height/8", unit: "px" },
      { name: "captionSize", range: "≥height/26", unit: "px" },
    ],
  },
  {
    id: "color-theory",
    category: "color-theory",
    concept: "Color theory and visual direction",
    definition:
      "Palette discipline: one base, one accent, one muted — plus how hue/saturation set mood before a single element moves.",
    why: "Color is read before shape or text; an undisciplined palette makes even good motion look cheap.",
    when: "Dark base + electric accent for tech/product; muted editorial palettes for documentary; high contrast for kinetic type.",
    whenNot: "Never use more than ~3 hues per scene; avoid accent-on-accent collisions (accent text over accent shapes).",
    implementation: "Palette {base, accent, muted} drives element fills and text colors; orbs/washes carry accent at low opacity (0.15-0.3) so text stays readable.",
    keywords: ["color", "colour", "palette", "hue", "contrast", "accent", "mood", "brand", "dark"],
    relatedSkills: ["title-card", "logo-reveal", "particle-burst"],
    examples: ["Spotify Wrapped gradients", "Stripe's muted-tech palette"],
    params: [
      { name: "accentOpacityWash", range: "0.15-0.3", unit: "opacity" },
      { name: "palette", range: "base+accent+muted hex", unit: "colors" },
    ],
  },
  {
    id: "motion-transitions",
    category: "motion-transitions",
    concept: "Motion transitions",
    definition:
      "How one scene/shot hands off to the next: cuts, fades, dips, wipes, matched-shape transitions.",
    why: "Transitions mark chapters — a dissolve says 'same thought continues', a dip-black says 'new section'.",
    when: "Fade for gentle continuation; dip-black for section changes; hard cut for energy/rhythm.",
    whenNot: "Avoid dip-black between two scenes of the same palette — it interrupts flow the viewer didn't ask for.",
    implementation: "Clip transitions: {in,out} × {fade, dip-black} on edge durations; A/B-roll overlap for real crossfades (incoming clip on the upper track fades in over the tail).",
    keywords: ["transition", "fade", "dissolve", "crossfade", "dip", "black", "wipe", "cut"],
    relatedSkills: ["title-card", "lower-third"],
    examples: ["Trailer hard-cut rhythm", "Documentary dissolve grammar"],
    params: [
      { name: "transitionTicks", range: "13500-54000", unit: "ticks" },
    ],
  },
  {
    id: "shape-morphing",
    category: "shape-morphing",
    concept: "Shape animation and morphing",
    definition:
      "One form becoming another — a square softening into a circle, a mark unfolding into a wordmark.",
    why: "Morphs are the most 'designed' transition — they imply one continuous intelligence moving through the piece.",
    when: "Logo reveals, icon-to-icon transitions, anything where identity continuity is the point.",
    whenNot: "When a cut or fade suffices; morphing between unrelated shapes with no visual correspondence reads gimmicky.",
    implementation: "ENGINE GAP: true path morphing isn't in the vocabulary — approximate with scale+rotation+cornerRadius changes on a single ShapeElement, or scale-out/scale-in A→B pairs sharing color. Flag when the brief demands true morphing.",
    keywords: ["morph", "morphing", "shape", "transform", "become", "blob", "path"],
    relatedSkills: ["logo-reveal"],
    examples: ["Airbnb Bélo reveal", "Google Assistant dots morph"],
    params: [
      { name: "morphTicks", range: "27000-72000", unit: "ticks" },
    ],
  },
  {
    id: "particle-systems",
    category: "particle-systems",
    concept: "Particle systems",
    definition:
      "Emitters producing many small elements with per-particle variation — bursts, trails, ambient fields.",
    why: "Particles add energy and physical texture without compositing cost; they sell 'impact' moments.",
    when: "Impact beats (logo landing, title resolving), celebratory accents, ambient drift behind title cards.",
    whenNot: "Under text (particles collide with readability); every beat (they're a spice); slow/emotional moments.",
    implementation: "EmitterElement: {rate, lifetime, speed, spread, direction, size, color, gravity} — deterministic (particle i born at i/rate). Place behind text (lower draw order) and keep bursts ≤ 1.5s.",
    keywords: ["particle", "particles", "emitter", "burst", "confetti", "spark", "ambient", "celebration"],
    relatedSkills: ["particle-burst", "logo-reveal", "title-card"],
    examples: ["Confetti bursts on CTA landings", "sparks on logo impact"],
    params: [
      { name: "rate", range: "30-200", unit: "particles/sec" },
      { name: "lifetime", range: "0.8-2", unit: "seconds" },
      { name: "speed", range: "200-600", unit: "px/sec" },
    ],
  },
  {
    id: "camera-parallax",
    category: "camera-parallax",
    concept: "Camera movement and parallax",
    definition:
      "Simulated depth: layers moving at different rates (parallax), or the whole frame pushing/pulling (camera moves).",
    why: "Parallax is the cheapest depth cue — a flat scene feels 3D when background moves slower than foreground.",
    when: "Scenes with layered elements; subtle drift on static titles keeps them alive.",
    whenNot: "Rapid montage (motion sickness risk); precision data visuals (parallax distorts readings).",
    implementation: "Different elements on different drift speeds via transform keys over the scene duration; a 'camera push' = scaleX/scaleY 1→1.04 slow on a group element. Keep parallax ≤ 3 layers.",
    keywords: ["camera", "parallax", "depth", "push", "drift", "zoom", "layer", "dolly"],
    relatedSkills: ["title-card", "kinetic-type"],
    examples: ["Multiplane camera classics", "Parallax title sequences"],
    params: [
      { name: "driftSpeed", range: "10-60", unit: "px/sec per layer" },
      { name: "pushAmount", range: "1.02-1.1", unit: "scale" },
    ],
  },
  {
    id: "rhythm-sync",
    category: "rhythm-sync",
    concept: "Rhythm and sound synchronization",
    definition:
      "Landing motion beats on audio events — cuts, reveals and particle bursts aligned to beats, onsets, or speech.",
    why: "Sync is the single biggest 'professional' tell; off-beat motion reads as amateur regardless of quality.",
    when: "Any edit with a music bed or clear speech; cut on beats, reveal on accents.",
    whenNot: "Over-syncing every micro-element to every beat — pick the 2-3 strongest beats per phrase.",
    implementation: "Audio onsets come from media-analysis audioEvents (kind 'onset'); align keyframe 'at' values and scene boundaries to the nearest onset within a small snap window (~150ms).",
    keywords: ["rhythm", "sync", "beat", "music", "onset", "audio", "tempo", "cut"],
    relatedSkills: ["kinetic-type", "particle-burst", "title-card"],
    examples: ["Beat-cut trailers", "lyric videos"],
    params: [
      { name: "snapWindow", range: "9000-18000", unit: "ticks" },
    ],
  },
  {
    id: "storytelling",
    category: "storytelling",
    concept: "Motion graphics storytelling",
    definition:
      "Structuring a piece as hook → build → payoff: the first 2-3s must earn the next 10.",
    why: "Motion design without narrative shape is a screensaver; the structure is what makes people finish watching.",
    when: "Promos, intros, explainers — anything longer than ~4s.",
    whenNot: "Single-purpose UI loops or icons — they don't have a story to tell.",
    implementation: "Blueprint scenes: hook (bold mark/statement, 2-4s) → body (feature/argument beats) → cta (wordmark + call). Each scene gets one idea; transitions mark chapter breaks.",
    keywords: ["story", "storytelling", "narrative", "hook", "structure", "promo", "explainer", "cta"],
    relatedSkills: ["title-card", "kinetic-type", "logo-reveal"],
    examples: ["Product launch films (Apple, Linear)", "Explain Everything style explainers"],
    params: [
      { name: "hookTicks", range: "180000-360000", unit: "ticks" },
    ],
  },
];
