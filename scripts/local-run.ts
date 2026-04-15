/**
 * Drive PR-Lens locally against any public PR using your own LLM credentials.
 *
 * This builds the env that `@actions/core` and `@actions/github` expect and
 * imports `src/run.ts` directly — every production code path is exercised on
 * your laptop. The comment is NOT posted to the PR; it is printed to stdout
 * because PR_LENS_DRY_RUN is set automatically in this entry.
 *
 * Required env:
 *   LLM_PROVIDER   one of: openai, anthropic, deepseek, google, groq,
 *                  mistral, xai, openrouter, openai-compatible
 *   LLM_API_KEY    API key for the selected provider
 *   LLM_MODEL      provider-native model identifier
 *
 * Conditionally required env:
 *   LLM_BASE_URL   base URL for the endpoint. Required ONLY when
 *                  LLM_PROVIDER=openai-compatible.
 *
 * Optional env:
 *   GITHUB_TOKEN   any GitHub PAT. Optional for public PRs — without one we
 *                  use the unauthenticated GitHub API (60 req/hour per IP,
 *                  enough for a few iterations). Required for private repos
 *                  and to avoid rate-limit headaches.
 *   MEMORY_PATH, MAX_FILES, MAX_DIFF_TOKENS, STEP_BUDGET
 *
 * Usage:
 *   bun scripts/local-run.ts <owner/repo>#<pr-number>
 *   bun scripts/local-run.ts https://github.com/<owner>/<repo>/pull/<pr-number>
 *
 * Examples:
 *   LLM_PROVIDER=openai \
 *   LLM_API_KEY=sk-... \
 *   LLM_MODEL=gpt-4.1 \
 *   bun scripts/local-run.ts vercel/ai#2000
 *
 *   LLM_PROVIDER=deepseek \
 *   LLM_API_KEY=sk-... \
 *   LLM_MODEL=deepseek-chat \
 *   GITHUB_TOKEN=ghp_... \
 *   bun scripts/local-run.ts https://github.com/sindresorhus/ky/pull/600
 *
 *   LLM_PROVIDER=openai-compatible \
 *   LLM_BASE_URL=https://vllm.internal/v1 \
 *   LLM_API_KEY=local \
 *   LLM_MODEL=qwen2.5-7b \
 *   bun scripts/local-run.ts https://github.com/sindresorhus/ky/pull/600
 */

import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

interface PrTarget {
  owner: string;
  repo: string;
  number: number;
}

function fail(msg: string): never {
  console.error(`local-run: ${msg}`);
  process.exit(2);
}

function parseTarget(s: string | undefined): PrTarget {
  if (!s) fail('pass a PR like "owner/repo#42" or "https://github.com/owner/repo/pull/42"');
  const url = s!.match(/^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/);
  if (url) return { owner: url[1]!, repo: url[2]!, number: Number.parseInt(url[3]!, 10) };
  const short = s!.match(/^([^/\s]+)\/([^#\s]+)#(\d+)$/);
  if (short) return { owner: short[1]!, repo: short[2]!, number: Number.parseInt(short[3]!, 10) };
  fail(`expected "owner/repo#number" or a github.com PR URL, got "${s}"`);
}

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) fail(`${name} is required`);
  return v!;
}

async function fetchPullRequest(t: PrTarget, token: string | undefined): Promise<unknown> {
  const url = `https://api.github.com/repos/${t.owner}/${t.repo}/pulls/${t.number}`;
  console.log(`[local-run] GET ${url}${token ? '' : ' (unauthenticated)'}`);
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'pr-lens-local-run',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { headers });
  if (res.status === 404) {
    fail(
      `GitHub returned 404 for ${url}. Likely causes:\n` +
        `  - the PR number does not exist in that repo\n` +
        `  - the repo is private (set GITHUB_TOKEN with repo scope)\n` +
        `  - the owner/repo is misspelled`,
    );
  }
  if (res.status === 403) {
    const remaining = res.headers.get('x-ratelimit-remaining');
    fail(
      `GitHub returned 403 (rate-limited? remaining=${remaining}). Set GITHUB_TOKEN to authenticate.`,
    );
  }
  if (!res.ok) fail(`GitHub PR fetch failed: ${res.status} ${res.statusText}`);
  return res.json();
}

async function main() {
  // Validate LLM env up front so users don't wait through a GitHub fetch first.
  const provider = requireEnv('LLM_PROVIDER');
  requireEnv('LLM_API_KEY');
  requireEnv('LLM_MODEL');
  if (provider === 'openai-compatible') requireEnv('LLM_BASE_URL');

  const target = parseTarget(process.argv[2]);
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    console.warn(
      '[local-run] GITHUB_TOKEN not set — using unauthenticated GitHub API ' +
        '(60 req/hour per IP). Set GITHUB_TOKEN to lift the limit or to access private repos.',
    );
  }

  const pr = await fetchPullRequest(target, token);
  const event = {
    action: 'synchronize',
    number: target.number,
    pull_request: pr,
    repository: {
      name: target.repo,
      owner: { login: target.owner },
      full_name: `${target.owner}/${target.repo}`,
    },
  };

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'pr-lens-'));
  const eventPath = path.join(tmp, 'event.json');
  await writeFile(eventPath, JSON.stringify(event, null, 2));

  // GitHub Actions runtime envs that @actions/github needs.
  process.env.GITHUB_EVENT_NAME = 'pull_request';
  process.env.GITHUB_EVENT_PATH = eventPath;
  process.env.GITHUB_REPOSITORY = `${target.owner}/${target.repo}`;
  process.env.GITHUB_WORKSPACE ??= process.cwd();
  process.env.GITHUB_SERVER_URL ??= 'https://github.com';
  process.env.GITHUB_API_URL ??= 'https://api.github.com';
  process.env.GITHUB_RUN_ID ??= 'local';

  // Always dry-run from this entry — never post a comment to a PR you don't own.
  process.env.PR_LENS_DRY_RUN = '1';

  // Mirror env vars into INPUT_* form for @actions/core's getInput().
  setInput('llm-provider', process.env.LLM_PROVIDER);
  setInput('llm-api-key', process.env.LLM_API_KEY);
  setInput('llm-model', process.env.LLM_MODEL);
  setInput('llm-base-url', process.env.LLM_BASE_URL);
  if (token) setInput('github-token', token);
  if (process.env.MEMORY_PATH) setInput('memory-path', process.env.MEMORY_PATH);
  if (process.env.MAX_FILES) setInput('max-files', process.env.MAX_FILES);
  if (process.env.MAX_DIFF_TOKENS) setInput('max-diff-tokens', process.env.MAX_DIFF_TOKENS);
  if (process.env.STEP_BUDGET) setInput('step-budget', process.env.STEP_BUDGET);

  const baseHint = process.env.LLM_BASE_URL ? ` base=${process.env.LLM_BASE_URL}` : '';
  console.log(
    `[local-run] target=${target.owner}/${target.repo}#${target.number} provider=${process.env.LLM_PROVIDER} model=${process.env.LLM_MODEL}${baseHint} dry-run=ON`,
  );

  const { run } = await import('../src/run.ts');
  await run();
}

function setInput(name: string, value: string | undefined): void {
  if (value == null || value === '') return;
  // @actions/core looks for INPUT_<UPPER_KEBAB> with spaces → underscores.
  const key = `INPUT_${name.replace(/ /g, '_').toUpperCase()}`;
  process.env[key] = value;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
