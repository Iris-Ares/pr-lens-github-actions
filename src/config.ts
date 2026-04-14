import * as core from '@actions/core';
import { z } from 'zod';

export const ConfigSchema = z.object({
  llmBaseUrl: z.string().url(),
  llmApiKey: z.string().min(1),
  llmModel: z.string().min(1),
  // Empty token is allowed for local dry-run against public PRs; when empty,
  // Octokit runs unauthenticated (read-only, rate-limited).
  githubToken: z.string(),
  memoryPath: z.string().min(1).default('.pr-lens/business.md'),
  maxFiles: z.number().int().positive().default(50),
  maxDiffTokens: z.number().int().positive().default(15_000),
  stepBudget: z.number().int().positive().default(12),
  commentMarker: z.string().min(1).default('<!-- pr-lens:main -->'),
});

export type Config = z.infer<typeof ConfigSchema>;

function intInput(name: string, fallback: number): number {
  const raw = core.getInput(name);
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) throw new Error(`Invalid integer for input "${name}": ${raw}`);
  return n;
}

/**
 * Read config from action inputs. Masks the API key immediately so it never
 * appears in logs if something downstream prints it.
 */
export function loadConfig(): Config {
  const llmApiKey = core.getInput('llm-api-key', { required: true });
  core.setSecret(llmApiKey);

  const raw = {
    llmBaseUrl: core.getInput('llm-base-url', { required: true }),
    llmApiKey,
    llmModel: core.getInput('llm-model', { required: true }),
    githubToken: core.getInput('github-token') || process.env.GITHUB_TOKEN || '',
    memoryPath: core.getInput('memory-path') || '.pr-lens/business.md',
    maxFiles: intInput('max-files', 50),
    maxDiffTokens: intInput('max-diff-tokens', 15_000),
    stepBudget: intInput('step-budget', 12),
    commentMarker: core.getInput('comment-marker') || '<!-- pr-lens:main -->',
  };

  if (raw.githubToken) core.setSecret(raw.githubToken);

  return ConfigSchema.parse(raw);
}
