/**
 * Tokenized semantic-ish match for the asset catalog. Same contract as
 * media-analysis' textMatchScore: multi-word queries score by coverage —
 * partial matches don't outrank a hit that covers every query token.
 */
export function tokenize(s: string): string[] {
  return s.toLowerCase().split(/[^a-z0-9]+/i).filter(Boolean);
}

interface Field { text: string; weight: number }

function tokenFieldScore(qt: string, hay: string[]): number {
  for (const h of hay) {
    if (h === qt) return 1;
  }
  for (const h of hay) {
    if (h.startsWith(qt) || qt.startsWith(h)) return 0.6;
  }
  return 0;
}

/**
 * 0 when the query covers nothing; higher = better. Coverage (fraction of
 * query tokens matched) dominates, weighted field hits break ties.
 */
export function assetMatchScore(query: string, fields: Field[]): number {
  const qTokens = tokenize(query);
  if (!qTokens.length) return 0;
  const hay = fields.map((f) => ({ weight: f.weight, toks: tokenize(f.text), text: f.text.toLowerCase() }));
  let covered = 0;
  let weighted = 0;
  for (const qt of qTokens) {
    let best = 0;
    for (const h of hay) {
      let s = tokenFieldScore(qt, h.toks);
      if (s === 0 && h.text.includes(qt)) s = 0.35; // substring fallback
      best = Math.max(best, s * h.weight);
    }
    if (best > 0) covered++;
    weighted += best;
  }
  if (!covered) return 0;
  return (covered / qTokens.length) * (0.5 + weighted / qTokens.length);
}
