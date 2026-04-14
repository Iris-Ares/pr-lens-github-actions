import { tool } from 'ai';
import { z } from 'zod';
import fg from 'fast-glob';
import path from 'node:path';
import { ensureInsideRoot } from './fs-safety.ts';

const MAX_RESULTS = 80;

export function listFilesTool(repoRoot: string) {
  return tool({
    description:
      'List files in the repository matching a glob pattern. Use to discover code organisation and related files. Results capped at 80 entries; narrow the pattern if truncated.',
    inputSchema: z.object({
      pattern: z
        .string()
        .min(1)
        .describe('Glob pattern relative to repo root, e.g. "src/**/*.ts" or "app/api/**/*".'),
    }),
    execute: async ({ pattern }) => {
      const stream = fg.stream(pattern, {
        cwd: repoRoot,
        onlyFiles: true,
        dot: false,
        followSymbolicLinks: false,
        suppressErrors: true,
      });
      const matches: string[] = [];
      for await (const entry of stream) {
        const rel = typeof entry === 'string' ? entry : entry.toString();
        const abs = path.resolve(repoRoot, rel);
        try {
          ensureInsideRoot(repoRoot, abs);
        } catch {
          continue;
        }
        matches.push(rel);
        if (matches.length >= MAX_RESULTS) break;
      }
      return {
        count: matches.length,
        truncated: matches.length >= MAX_RESULTS,
        files: matches,
      };
    },
  });
}
