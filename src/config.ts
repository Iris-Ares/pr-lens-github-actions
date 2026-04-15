import * as core from '@actions/core';
import { z } from 'zod';

export const PROVIDER_NAMES = [
  'openai',
  'anthropic',
  'deepseek',
  'google',
  'groq',
  'mistral',
  'xai',
  'openrouter',
  'openai-compatible',
] as const;

export type ProviderName = (typeof PROVIDER_NAMES)[number];

export const ConfigSchema = z
  .object({
    llmProvider: z.enum(PROVIDER_NAMES),
    llmApiKey: z.string().min(1),
    llmModel: z.string().min(1),
    // Only meaningful for the 'openai-compatible' provider. Required in that case.
    llmBaseUrl: z.string().url().optional(),
    // Empty token is allowed for local dry-run against public PRs; when empty,
    // Octokit runs unauthenticated (read-only, rate-limited).
    githubToken: z.string(),
    memoryPath: z.string().min(1).default('.pr-lens/business.md'),
    maxFiles: z.number().int().positive().default(50),
    maxDiffTokens: z.number().int().positive().default(15_000),
    stepBudget: z.number().int().positive().default(12),
    commentMarker: z.string().min(1).default('<!-- pr-lens:main -->'),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.llmProvider === 'openai-compatible' && !cfg.llmBaseUrl) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['llmBaseUrl'],
        message: "llm-base-url is required when llm-provider is 'openai-compatible'",
      });
    }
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

  const rawBaseUrl = core.getInput('llm-base-url');
  const raw = {
    llmProvider: core.getInput('llm-provider', { required: true }),
    llmApiKey,
    llmModel: core.getInput('llm-model', { required: true }),
    llmBaseUrl: rawBaseUrl ? rawBaseUrl : undefined,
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
