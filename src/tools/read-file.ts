import { tool } from 'ai';
import { z } from 'zod';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { ensureInsideRoot, isLikelyBinary } from './fs-safety.ts';

const MAX_BYTES = 32 * 1024; // 32KB hard ceiling per call — prevents context blow-up
const DEFAULT_MAX_LINES = 300;

export function readFileTool(repoRoot: string) {
  return tool({
    description:
      'Read a UTF-8 text file from the repo. Rejects binaries and files over 32KB. By default returns up to 300 lines; pass `max_lines` or `start_line`+`max_lines` to get a slice. Use grep first to locate interesting regions.',
    inputSchema: z.object({
      path: z.string().min(1).describe('File path relative to repo root.'),
      start_line: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('1-based line to start reading from. Default: 1.'),
      max_lines: z
        .number()
        .int()
        .positive()
        .max(600)
        .optional()
        .describe('Cap on returned lines. Default: 300. Max: 600.'),
    }),
    execute: async ({ path: relPath, start_line, max_lines }) => {
      const abs = ensureInsideRoot(repoRoot, path.resolve(repoRoot, relPath));
      const s = await stat(abs).catch(() => null);
      if (!s || !s.isFile()) return { error: `not a file: ${relPath}` } as const;
      if (s.size > MAX_BYTES) {
        return {
          error: `file too large (${s.size} bytes > ${MAX_BYTES}); use grep to locate relevant lines first`,
        } as const;
      }
      const buf = await readFile(abs);
      if (isLikelyBinary(buf)) return { error: `binary file: ${relPath}` } as const;

      const lines = buf.toString('utf8').split('\n');
      const from = Math.max(0, (start_line ?? 1) - 1);
      const take = Math.min(max_lines ?? DEFAULT_MAX_LINES, lines.length - from);
      const slice = lines.slice(from, from + take);
      return {
        path: relPath,
        bytes: s.size,
        totalLines: lines.length,
        startLine: from + 1,
        endLine: from + slice.length,
        truncated: from + slice.length < lines.length,
        content: slice.join('\n'),
      };
    },
  });
}
