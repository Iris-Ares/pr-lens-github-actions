import * as core from '@actions/core';
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from './config.ts';
import { makeOctokit, ghContext } from './github/client.ts';
import { fetchPrContext } from './github/pr-context.ts';
import { compressDiff } from './github/diff.ts';
import { upsertStickyComment } from './github/comment.ts';
import { buildModel } from './ai/provider.ts';
import { runAgent } from './ai/agent.ts';
import type { VerifyReport } from './ai/schemas.ts';
import { renderCommentBody } from './render/comment-body.ts';
import { log } from './utils/logger.ts';

/**
 * Full structured output written to `PR_LENS_REPORT_JSON` (if set).
 * Consumed by the eval harness and usable as a stable machine-readable
 * artifact for any other downstream automation.
 */
export interface PrLensRunOutput {
  report: VerifyReport;
  pr: {
    owner: string;
    repo: string;
    number: number;
    headSha: string;
    baseSha: string;
    isFromFork: boolean;
    changedFiles: string[];
  };
  agent: {
    steps: number;
    submittedViaTool: boolean;
    usage: {
      inputTokens: number | null;
      outputTokens: number | null;
      totalTokens: number | null;
    };
  };
  diff: {
    includedFiles: number;
    droppedFiles: number;
    estimatedTokens: number;
  };
  config: {
    model: string;
    stepBudget: number;
    maxDiffTokens: number;
    maxFiles: number;
  };
  durationMs: number;
}

export async function run(): Promise<void> {
  const startedAt = Date.now();
  const config = loadConfig();
  const octokit = makeOctokit(config.githubToken);

  const pr = ghContext.payload.pull_request;
  if (!pr) {
    log.warn('Not running on a pull_request event — nothing to do.');
    return;
  }

  const { owner, repo } = ghContext.repo;
  const prNumber = pr.number;
  const repoRoot = process.env.GITHUB_WORKSPACE || process.cwd();

  log.info(`PR-Lens: ${owner}/${repo}#${prNumber} (head ${pr.head?.sha?.slice(0, 8)})`);

  const prContext = await log.group('Fetch PR context', async () =>
    fetchPrContext(octokit, owner, repo, prNumber, config.maxFiles),
  );
  log.info(`Fetched ${prContext.files.length} changed files`);

  if (prContext.isFromFork) {
    log.warn(
      'PR is from a fork. GITHUB_TOKEN is typically read-only on fork PRs, so ' +
        'the sticky comment write will likely fail with 403. Consider using ' +
        'pull_request_target with care (runs trusted code against untrusted refs).',
    );
  }

  const diff = compressDiff(prContext.files, config.maxDiffTokens);
  log.info(
    `Compressed diff: ${diff.includedFiles.length} included, ${diff.droppedFiles.length} dropped, ~${diff.estimatedTokens} tokens`,
  );

  const model = buildModel({
    provider: config.llmProvider,
    apiKey: config.llmApiKey,
    modelId: config.llmModel,
    baseUrl: config.llmBaseUrl,
  });

  const agentResult = await log.group('Agent run', async () =>
    runAgent({
      model,
      pr: prContext,
      diff,
      repoRoot,
      memoryPath: config.memoryPath,
      stepBudget: config.stepBudget,
    }),
  );
  log.info(
    `Agent produced ${agentResult.report.checklist.length} checklist items in ${agentResult.steps} steps ` +
      `(submitted=${agentResult.submittedViaTool}, tokens: in=${agentResult.usage.inputTokens ?? '?'} out=${agentResult.usage.outputTokens ?? '?'})`,
  );

  // --- Structured output side-channel (eval harness consumes this) ---------
  const jsonPath = process.env.PR_LENS_REPORT_JSON;
  if (jsonPath) {
    const output: PrLensRunOutput = {
      report: agentResult.report,
      pr: {
        owner: prContext.owner,
        repo: prContext.repo,
        number: prContext.number,
        headSha: prContext.headSha,
        baseSha: prContext.baseSha,
        isFromFork: prContext.isFromFork,
        changedFiles: prContext.files.map((f) => f.filename),
      },
      agent: {
        steps: agentResult.steps,
        submittedViaTool: agentResult.submittedViaTool,
        usage: {
          inputTokens: agentResult.usage.inputTokens ?? null,
          outputTokens: agentResult.usage.outputTokens ?? null,
          totalTokens: agentResult.usage.totalTokens ?? null,
        },
      },
      diff: {
        includedFiles: diff.includedFiles.length,
        droppedFiles: diff.droppedFiles.length,
        estimatedTokens: diff.estimatedTokens,
      },
      config: {
        model: config.llmModel,
        stepBudget: config.stepBudget,
        maxDiffTokens: config.maxDiffTokens,
        maxFiles: config.maxFiles,
      },
      durationMs: Date.now() - startedAt,
    };
    await mkdir(path.dirname(jsonPath), { recursive: true });
    await writeFile(jsonPath, JSON.stringify(output, null, 2));
    log.info(`Wrote structured output to ${jsonPath}`);
  }

  const runUrl =
    process.env.GITHUB_SERVER_URL && process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_SERVER_URL}/${owner}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : undefined;

  const body = renderCommentBody({
    report: agentResult.report,
    memoryPath: config.memoryPath,
    model: config.llmModel,
    steps: agentResult.steps,
    tokensTotal: agentResult.usage.totalTokens,
    runUrl,
    headSha: prContext.headSha,
  });

  if (process.env.PR_LENS_DRY_RUN === '1') {
    log.warn('PR_LENS_DRY_RUN=1 — skipping GitHub comment write. Dumping comment body below.');
    process.stdout.write('\n========== PR-Lens comment body ==========\n');
    process.stdout.write(body + '\n');
    process.stdout.write('========== end ==========\n');
    core.setOutput('checklist-count', String(agentResult.report.checklist.length));
    return;
  }

  try {
    const result = await upsertStickyComment({
      octokit,
      owner,
      repo,
      issueNumber: prNumber,
      marker: config.commentMarker,
      body,
    });
    log.info(`Comment ${result.action}: ${result.htmlUrl}`);
    core.setOutput('comment-url', result.htmlUrl);
    core.setOutput('checklist-count', String(agentResult.report.checklist.length));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log.warn(`Failed to upsert sticky comment: ${msg}`);
    // Emit the body to the job summary so the user can still see it.
    await core.summary
      .addHeading('PR-Lens could not post a comment')
      .addCodeBlock(msg)
      .addRaw(body)
      .write();
  }
}
