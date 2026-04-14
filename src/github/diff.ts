import type { PrFile } from './pr-context.ts';
import { estimateTokens } from '../utils/tokens.ts';

export interface CompressedDiff {
  /** Patch text ready to be embedded in an LLM prompt. */
  compressedPatch: string;
  /** Files whose patch was included verbatim. */
  includedFiles: string[];
  /** Files whose patch was dropped (header only kept). The agent can `read_file` these. */
  droppedFiles: string[];
  /** Estimated token count of compressedPatch. */
  estimatedTokens: number;
}

/**
 * Heuristic priority: lower score = more likely to carry business meaning =
 * included first. Inspired by pr-agent's `pr_processing.py` compression step
 * but tuned for generic TS/JS/Python/Go repos.
 */
const DEPRIORITISE_PATTERNS: readonly RegExp[] = [
  /(^|\/)(node_modules|dist|build|out|coverage|\.next|\.turbo|\.cache|vendor)\//,
  /(^|\/)(package-lock\.json|bun\.lockb?|pnpm-lock\.yaml|yarn\.lock|poetry\.lock|Cargo\.lock|go\.sum)$/,
  /\.(min\.(js|css)|map|snap|lock)$/,
  /(^|\/)(__snapshots__|fixtures?|testdata)\//,
];

const PRIORITISE_PATTERNS: readonly RegExp[] = [
  /(^|\/)(src|app|lib|pages|server|services|domain|core)\//,
  /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|rb|java|kt|swift|php)$/,
];

function scoreFile(f: PrFile): number {
  let s = 100;
  for (const re of DEPRIORITISE_PATTERNS) if (re.test(f.filename)) s += 1000;
  for (const re of PRIORITISE_PATTERNS) if (re.test(f.filename)) s -= 50;
  // Smaller changes first among equals — they are usually easier-to-interpret signal.
  s += Math.min(500, f.changes);
  return s;
}

function fileHeader(f: PrFile): string {
  const rename = f.previousFilename ? ` (renamed from ${f.previousFilename})` : '';
  return `### ${f.status.toUpperCase()} ${f.filename}${rename} [+${f.additions}/-${f.deletions}]`;
}

export function compressDiff(files: PrFile[], maxTokens: number): CompressedDiff {
  const sorted = [...files].sort((a, b) => scoreFile(a) - scoreFile(b));
  const parts: string[] = [];
  const included: string[] = [];
  const dropped: string[] = [];
  let used = 0;

  for (const f of sorted) {
    const header = fileHeader(f);
    const patch = f.patch?.trim() ?? '';

    if (!patch) {
      // Binary / removed / too-large-to-patch: keep just the header.
      const block = `${header}\n(no inline patch — binary, removed, or too large)\n`;
      const cost = estimateTokens(block);
      if (used + cost > maxTokens) {
        dropped.push(f.filename);
        continue;
      }
      parts.push(block);
      used += cost;
      included.push(f.filename);
      continue;
    }

    const full = `${header}\n\`\`\`diff\n${patch}\n\`\`\`\n`;
    const cost = estimateTokens(full);

    if (used + cost <= maxTokens) {
      parts.push(full);
      used += cost;
      included.push(f.filename);
    } else {
      // Fall back to just the header — the agent can still discover the file
      // via list_changed_files and read_file on demand.
      const headerOnly = `${header}\n(patch omitted — over diff token budget; use read_file to inspect)\n`;
      const hCost = estimateTokens(headerOnly);
      if (used + hCost <= maxTokens) {
        parts.push(headerOnly);
        used += hCost;
      }
      dropped.push(f.filename);
    }
  }

  const compressedPatch = parts.join('\n');
  return {
    compressedPatch,
    includedFiles: included,
    droppedFiles: dropped,
    estimatedTokens: estimateTokens(compressedPatch),
  };
}
