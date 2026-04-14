import { tool } from 'ai';
import { z } from 'zod';
import { spawn } from 'node:child_process';
import fg from 'fast-glob';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureInsideRoot, isLikelyBinary } from './fs-safety.ts';

const MAX_MATCHES = 60;

export function grepTool(repoRoot: string) {
  return tool({
    description:
      'Search file contents with a regex. Uses ripgrep if available, otherwise a JS fallback. Returns up to 60 matches with file:line:snippet. Use to locate feature flags, domain terms, callers of a function, etc.',
    inputSchema: z.object({
      pattern: z.string().min(1).describe('Regex pattern (ripgrep/ECMA dialect).'),
      path_glob: z
        .string()
        .optional()
        .describe('Optional glob filter, e.g. "src/**/*.ts". Defaults to whole repo.'),
      case_insensitive: z.boolean().optional().default(false),
    }),
    execute: async ({ pattern, path_glob, case_insensitive }) => {
      const rgResult = await tryRipgrep(repoRoot, pattern, path_glob, case_insensitive ?? false);
      if (rgResult) return rgResult;
      return jsGrep(repoRoot, pattern, path_glob, case_insensitive ?? false);
    },
  });
}

async function tryRipgrep(
  repoRoot: string,
  pattern: string,
  glob: string | undefined,
  ci: boolean,
): Promise<{ matches: Array<{ file: string; line: number; text: string }>; truncated: boolean; engine: 'rg' } | null> {
  return new Promise((resolve) => {
    const args = ['--no-heading', '--line-number', '--color=never', '--max-count=60'];
    if (ci) args.push('-i');
    if (glob) args.push('-g', glob);
    args.push('--', pattern, '.');

    let proc;
    try {
      proc = spawn('rg', args, { cwd: repoRoot });
    } catch {
      return resolve(null);
    }
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => (stdout += d.toString('utf8')));
    proc.stderr.on('data', (d) => (stderr += d.toString('utf8')));
    proc.on('error', () => resolve(null));
    proc.on('close', (code) => {
      if (code !== 0 && code !== 1) {
        // rg exits 1 on "no matches" — that's fine. Anything else => fallback.
        return resolve(null);
      }
      const matches: Array<{ file: string; line: number; text: string }> = [];
      for (const raw of stdout.split('\n')) {
        if (!raw) continue;
        const m = raw.match(/^(.*?):(\d+):(.*)$/);
        if (!m) continue;
        matches.push({ file: m[1]!, line: Number.parseInt(m[2]!, 10), text: m[3]! });
        if (matches.length >= MAX_MATCHES) break;
      }
      void stderr;
      resolve({ matches, truncated: matches.length >= MAX_MATCHES, engine: 'rg' });
    });
  });
}

async function jsGrep(
  repoRoot: string,
  pattern: string,
  globPattern: string | undefined,
  ci: boolean,
): Promise<{ matches: Array<{ file: string; line: number; text: string }>; truncated: boolean; engine: 'js' }> {
  const re = new RegExp(pattern, ci ? 'i' : '');
  const stream = fg.stream(globPattern ?? '**/*', {
    cwd: repoRoot,
    onlyFiles: true,
    dot: false,
    followSymbolicLinks: false,
    ignore: ['**/node_modules/**', '**/dist/**', '**/.git/**'],
    suppressErrors: true,
  });
  const matches: Array<{ file: string; line: number; text: string }> = [];

  for await (const entry of stream) {
    if (matches.length >= MAX_MATCHES) break;
    const rel = typeof entry === 'string' ? entry : entry.toString();
    const abs = path.resolve(repoRoot, rel);
    try {
      ensureInsideRoot(repoRoot, abs);
    } catch {
      continue;
    }
    let buf: Buffer;
    try {
      buf = await readFile(abs);
    } catch {
      continue;
    }
    if (buf.byteLength > 1_000_000) continue;
    if (isLikelyBinary(buf)) continue;
    const lines = buf.toString('utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i]!)) {
        matches.push({ file: rel, line: i + 1, text: lines[i]!.slice(0, 300) });
        if (matches.length >= MAX_MATCHES) break;
      }
    }
  }
  return { matches, truncated: matches.length >= MAX_MATCHES, engine: 'js' };
}
