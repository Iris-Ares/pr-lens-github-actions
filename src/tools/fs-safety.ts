import path from 'node:path';

/**
 * Throws if `target` resolves outside `root`. Prevents the agent from reading
 * files on the runner outside the checked-out repo (e.g. `/etc/passwd`,
 * `../../actions/runner/...`).
 */
export function ensureInsideRoot(root: string, target: string): string {
  const resolvedRoot = path.resolve(root) + path.sep;
  const resolvedTarget = path.resolve(target);
  if (resolvedTarget !== path.resolve(root) && !resolvedTarget.startsWith(resolvedRoot)) {
    throw new Error(`Path ${target} escapes repo root`);
  }
  return resolvedTarget;
}

export function isLikelyBinary(buf: Uint8Array, sampleSize = 8000): boolean {
  const n = Math.min(buf.byteLength, sampleSize);
  let suspicious = 0;
  for (let i = 0; i < n; i++) {
    const b = buf[i]!;
    if (b === 0) return true;
    // Control chars that aren't tab/newline/CR
    if (b < 0x09 || (b > 0x0d && b < 0x20)) suspicious++;
  }
  return suspicious / Math.max(1, n) > 0.3;
}
