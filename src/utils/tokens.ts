/**
 * Cheap token estimator. We budget diffs and prompts coarsely; we don't need
 * per-model accuracy. 1 token ≈ 4 characters is the widely-cited rule for
 * English source code and prose alike. Overestimates slightly for ASCII-heavy
 * diffs, which is what we want when budgeting.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}
