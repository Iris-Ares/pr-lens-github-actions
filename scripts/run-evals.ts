/**
 * Eval harness for PR-Lens.
 *
 * Loads `.env`, reads `evals/cases.json`, runs the agent against each PR via
 * `scripts/local-run.ts`, pipes the structured JSON output (via
 * `PR_LENS_REPORT_JSON`) through the mechanical rubric scorer, and writes
 * per-case markdown + a scored summary under `evals/results/<run-id>/`.
 *
 * Usage:
 *   bun scripts/run-evals.ts                # run every case in cases.json
 *   bun scripts/run-evals.ts ky-*           # glob match by id
 *
 * Required env (.env or shell):
 *   LLM_BASE_URL, LLM_API_KEY, LLM_MODEL
 *
 * Optional env:
 *   GITHUB_TOKEN       lift the 60 req/h anonymous GitHub rate limit
 *   EVAL_CASES         alternate cases file (default: evals/cases.json)
 *   EVAL_CONCURRENCY   parallel cases (default: 1)
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import type { PrLensRunOutput } from '../src/run.ts';
import { scoreRun, type RubricScore } from '../src/evals/scorer.ts';

interface Case {
  id: string;
  pr: string;
  notes?: string;
}

interface CaseResult {
  case: Case;
  ok: boolean;
  exitCode: number;
  durationMs: number;
  output: PrLensRunOutput | null;
  score: RubricScore | null;
  log: string;
}

function fail(msg: string): never {
  console.error(`run-evals: ${msg}`);
  process.exit(2);
}

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) fail(`${name} is required (set in .env or your shell)`);
  return v!;
}

async function loadCases(file: string): Promise<Case[]> {
  const raw = await Bun.file(file).text().catch(() => fail(`cannot read cases file: ${file}`));
  let parsed: { cases?: Case[] };
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    fail(`invalid JSON in ${file}: ${(e as Error).message}`);
  }
  if (!Array.isArray(parsed.cases) || parsed.cases.length === 0) {
    fail(`no cases found in ${file}`);
  }
  const seen = new Set<string>();
  for (const c of parsed.cases) {
    if (!c.id || !c.pr) fail(`every case needs { id, pr }: ${JSON.stringify(c)}`);
    if (seen.has(c.id)) fail(`duplicate case id: ${c.id}`);
    seen.add(c.id);
  }
  return parsed.cases;
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

function filterCases(all: Case[], patterns: string[]): Case[] {
  if (patterns.length === 0) return all;
  const regexes = patterns.map(globToRegex);
  return all.filter((c) => regexes.some((re) => re.test(c.id)));
}

function runCase(c: Case, jsonPath: string): Promise<{
  exitCode: number;
  log: string;
  durationMs: number;
}> {
  return new Promise((resolve) => {
    const start = Date.now();
    const proc = spawn('bun', ['scripts/local-run.ts', c.pr], {
      cwd: process.cwd(),
      env: { ...process.env, PR_LENS_REPORT_JSON: jsonPath },
    });
    const chunks: string[] = [];
    proc.stdout.on('data', (d) => chunks.push(d.toString('utf8')));
    proc.stderr.on('data', (d) => chunks.push(d.toString('utf8')));
    proc.on('close', (code) =>
      resolve({ exitCode: code ?? -1, log: chunks.join(''), durationMs: Date.now() - start }),
    );
    proc.on('error', (e) =>
      resolve({ exitCode: -1, log: e.stack ?? e.message, durationMs: Date.now() - start }),
    );
  });
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, idx: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx]!, idx);
    }
  });
  await Promise.all(workers);
  return results;
}

function fmtMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function scoreEmoji(score: number): string {
  if (score >= 85) return '🟢';
  if (score >= 60) return '🟡';
  return '🔴';
}

function checkCell(check: { pass: boolean; score: number; detail: string }): string {
  return `${scoreEmoji(check.score)} ${check.score}<br /><sub>${escapeTableCell(check.detail)}</sub>`;
}

function escapeTableCell(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\n+/g, ' ');
}

async function writeResultMarkdown(dir: string, r: CaseResult, model: string): Promise<void> {
  const md: string[] = [];
  md.push(`# ${r.case.id}`);
  md.push('');
  md.push(`- **PR**: ${r.case.pr}`);
  md.push(`- **Status**: ${r.ok ? '✅ produced report' : '❌ failed'} (exit ${r.exitCode})`);
  md.push(`- **Duration**: ${fmtMs(r.durationMs)}`);
  md.push(`- **Model**: \`${model}\``);

  if (r.output) {
    const { report, agent, diff } = r.output;
    md.push(`- **Checklist items**: ${report.checklist.length}`);
    md.push(`- **Agent steps**: ${agent.steps}`);
    md.push(`- **Submitted via submit_report**: ${agent.submittedViaTool ? 'yes' : 'no (rescue path)'}`);
    md.push(
      `- **Tokens (in/out/total)**: ${agent.usage.inputTokens ?? '?'} / ${agent.usage.outputTokens ?? '?'} / ${agent.usage.totalTokens ?? '?'}`,
    );
    md.push(
      `- **Diff**: ${diff.includedFiles} files / ~${diff.estimatedTokens} tokens (dropped ${diff.droppedFiles})`,
    );
  }

  if (r.score) {
    md.push('');
    md.push(`## Score: ${scoreEmoji(r.score.overall)} ${r.score.overall} / 100`);
    md.push('');
    md.push('| Dimension | Score | Detail |');
    md.push('|-----------|-------|--------|');
    for (const [name, check] of Object.entries(r.score.dimensions)) {
      md.push(`| ${name} | ${scoreEmoji(check.score)} ${check.score} | ${escapeTableCell(check.detail)} |`);
    }
  }

  if (r.case.notes) {
    md.push('');
    md.push(`**Notes:** ${r.case.notes}`);
  }

  if (r.output) {
    md.push('');
    md.push('## Generated Verify Checklist');
    md.push('');
    md.push(r.output.report.summary.trim());
    md.push('');
    for (const item of r.output.report.checklist) {
      md.push(`### ${item.id} · ${item.area} · risk=${item.risk}`);
      if (item.preconditions.length) {
        md.push('');
        md.push('**Preconditions**');
        for (const p of item.preconditions) md.push(`- ${p}`);
      }
      md.push('');
      md.push('**Steps**');
      item.steps.forEach((s, i) => md.push(`${i + 1}. ${s}`));
      md.push('');
      md.push(`**Expected:** ${item.expected}`);
      if (item.evidence.length) {
        md.push('');
        md.push('**Evidence**');
        for (const e of item.evidence) md.push(`- \`${e}\``);
      }
      md.push('');
    }
    if (r.output.report.memory_patch) {
      md.push('### Memory patch (proposed)');
      md.push('');
      md.push('```json');
      md.push(JSON.stringify(r.output.report.memory_patch, null, 2));
      md.push('```');
      md.push('');
    }
  } else {
    md.push('');
    md.push('## No structured report was produced');
    md.push('');
    md.push('Run exited before `PR_LENS_REPORT_JSON` was written. See process log below.');
  }

  md.push('');
  md.push('<details><summary>Full process log (stdout + stderr)</summary>');
  md.push('');
  md.push('```');
  md.push(r.log.length > 200_000 ? r.log.slice(0, 200_000) + '\n[…log truncated…]' : r.log);
  md.push('```');
  md.push('');
  md.push('</details>');
  await writeFile(path.join(dir, `${r.case.id}.md`), md.join('\n'));
}

async function writeSummary(
  dir: string,
  results: CaseResult[],
  model: string,
): Promise<void> {
  const produced = results.filter((r) => r.output).length;
  const scores = results.filter((r) => r.score).map((r) => r.score!.overall);
  const avg =
    scores.length > 0
      ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
      : 0;

  const md: string[] = [];
  md.push('# PR-Lens eval run');
  md.push('');
  md.push(`- **When**: ${new Date().toISOString()}`);
  md.push(`- **Model**: \`${model}\``);
  md.push(`- **Cases**: ${results.length} total — ${produced} produced a report · average score **${avg} / 100**`);
  md.push('');
  md.push('## Scored results');
  md.push('');
  md.push(
    '| Case | Overall | Size | Risk diversity | Evidence resolves | Business framing | Finalization | Cost |',
  );
  md.push(
    '|------|---------|------|----------------|-------------------|------------------|--------------|------|',
  );
  for (const r of results) {
    if (!r.score) {
      md.push(
        `| [\`${r.case.id}\`](./${r.case.id}.md) | ❌ failed | – | – | – | – | – | – |`,
      );
      continue;
    }
    const d = r.score.dimensions;
    md.push(
      `| [\`${r.case.id}\`](./${r.case.id}.md) | ${scoreEmoji(r.score.overall)} **${r.score.overall}** | ${checkCell(d.checklist_size)} | ${checkCell(d.risk_diversity)} | ${checkCell(d.evidence_refs_resolve)} | ${checkCell(d.business_framing)} | ${checkCell(d.finalization)} | ${checkCell(d.cost)} |`,
    );
  }

  md.push('');
  md.push('## Rubric reference');
  md.push('');
  md.push('- **checklist_size** (10%): 3-12 items is the sweet spot');
  md.push('- **risk_diversity** (15%): at least two distinct risk levels across items');
  md.push('- **evidence_refs_resolve** (30%): share of `file:line` evidence refs that point at real PR-changed files');
  md.push('- **business_framing** (15%): lexical heuristic — user/flow language vs code-review language');
  md.push('- **finalization** (20%): whether the agent ended via `submit_report` (clean) or the rescue path (fragile)');
  md.push('- **cost** (10%): token and wall-clock ceilings (60k tokens / 10 min)');
  md.push('');
  md.push('Open the per-case markdown for the full generated checklist, evidence, memory-patch proposal, and raw process log.');
  await writeFile(path.join(dir, 'summary.md'), md.join('\n'));
}

async function main() {
  requireEnv('LLM_BASE_URL');
  requireEnv('LLM_API_KEY');
  const model = requireEnv('LLM_MODEL');

  const casesFile = process.env.EVAL_CASES ?? 'evals/cases.json';
  const concurrency = Math.max(1, Number.parseInt(process.env.EVAL_CONCURRENCY ?? '1', 10));

  const all = await loadCases(casesFile);
  const filters = process.argv.slice(2);
  const cases = filterCases(all, filters);
  if (cases.length === 0) fail(`no cases matched filters: ${filters.join(' ')}`);

  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = path.join('evals', 'results', runId);
  await mkdir(outDir, { recursive: true });

  console.log(
    `[run-evals] ${cases.length} case(s) · concurrency=${concurrency} · model=${model} · out=${outDir}`,
  );

  const results = await runWithConcurrency(cases, concurrency, async (c, idx) => {
    const tag = `[${idx + 1}/${cases.length}] ${c.id}`;
    const jsonPath = path.resolve(outDir, `${c.id}.json`);
    console.log(`${tag} → ${c.pr} …`);

    const spawned = await runCase(c, jsonPath);

    let output: PrLensRunOutput | null = null;
    try {
      const buf = await readFile(jsonPath, 'utf8');
      output = JSON.parse(buf) as PrLensRunOutput;
    } catch {
      // no json was written — run failed before the side-channel fired
    }

    const score = output ? scoreRun(output) : null;
    const result: CaseResult = {
      case: c,
      ok: output !== null,
      exitCode: spawned.exitCode,
      durationMs: spawned.durationMs,
      output,
      score,
      log: spawned.log,
    };

    console.log(
      `${tag} ${result.ok ? '✅' : '❌'} score=${score?.overall ?? '–'} exit=${spawned.exitCode} time=${fmtMs(spawned.durationMs)}${output ? ` checklist=${output.report.checklist.length} submittedViaTool=${output.agent.submittedViaTool}` : ''}`,
    );
    await writeResultMarkdown(outDir, result, model);
    return result;
  });

  await writeSummary(outDir, results, model);

  const produced = results.filter((r) => r.output).length;
  const minScore = results.filter((r) => r.score).reduce((m, r) => Math.min(m, r.score!.overall), 100);
  console.log(
    `[run-evals] done — ${produced}/${results.length} produced · min score=${minScore} → ${path.join(outDir, 'summary.md')}`,
  );
  // Exit non-zero if anything scored below 60 OR if any case failed outright.
  process.exit(produced === results.length && minScore >= 60 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
