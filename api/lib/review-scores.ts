/**
 * Review scores are stored out of 100. Models asked for a score sometimes answer on a 1–5 or 1–10 scale even when the
 * schema says 0–100 (seen with gemma4 in the creative-director review, 2026-12-05: every score was 4 or 5). Reading
 * those as percentages would show a strong concept as 4/100. When every score fits a small scale, it is converted.
 */
export function scoresOutOf100<T extends Record<string, number>>(scores: T): T {
  const values = Object.values(scores).filter((value) => Number.isFinite(value));
  if (!values.length) return scores;
  const highest = Math.max(...values);
  const factor = highest <= 5 ? 20 : highest <= 10 ? 10 : 1;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(scores)) {
    out[key] = Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value * factor))) : value;
  }
  return out as T;
}
