import { tool } from 'ai';
import { z } from 'zod';
import { spawn } from 'node:child_process';

const MAX_OUTPUT = 64_000;

function git(repoRoot: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn('git', args, { cwd: repoRoot });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => {
      if (stdout.length < MAX_OUTPUT) stdout += d.toString('utf8');
    });
    proc.stderr.on('data', (d) => {
      if (stderr.length < MAX_OUTPUT) stderr += d.toString('utf8');
    });
    proc.on('error', (e) => resolve({ code: -1, stdout: '', stderr: e.message }));
    proc.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

export function gitDiffTool(repoRoot: string) {
  return tool({
    description:
      'Run `git diff` between two refs, optionally scoped to a path. Useful for inspecting changes to a specific file across the PR or comparing against history.',
    inputSchema: z.object({
      base: z.string().min(1).describe('Base ref/sha.'),
      head: z.string().min(1).describe('Head ref/sha.'),
      path: z.string().optional().describe('Optional file path to scope the diff.'),
    }),
    execute: async ({ base, head, path: p }) => {
      const args = ['diff', '--unified=3', `${base}...${head}`];
      if (p) args.push('--', p);
      const { code, stdout, stderr } = await git(repoRoot, args);
      if (code !== 0) return { error: stderr || `git diff exited ${code}` } as const;
      return {
        bytes: stdout.length,
        truncated: stdout.length >= MAX_OUTPUT,
        diff: stdout,
      };
    },
  });
}

export function gitLogTool(repoRoot: string) {
  return tool({
    description:
      'Show the last N commits that touched a path. Use to infer the business history of an area of code.',
    inputSchema: z.object({
      path: z.string().min(1).describe('File or directory path relative to repo root.'),
      limit: z.number().int().positive().max(30).optional().default(10),
    }),
    execute: async ({ path: p, limit }) => {
      const { code, stdout, stderr } = await git(repoRoot, [
        'log',
        `-n`,
        String(limit),
        '--pretty=format:%h %ad %an%n    %s',
        '--date=short',
        '--',
        p,
      ]);
      if (code !== 0) return { error: stderr || `git log exited ${code}` } as const;
      return { commits: stdout.trim() };
    },
  });
}
