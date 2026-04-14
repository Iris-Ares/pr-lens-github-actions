import type { PrLensRunOutput } from '../run.ts';

/**
 * Mechanical rubric for a PR-Lens run. These checks are cheap, deterministic,
 * and independent of any LLM judgement — they catch specific failure modes
 * we've seen in practice (empty checklists, invented file paths, all-high or
 * all-low risk walls, runaway cost).
 *
 * A `Check` is ~"did this dimension pass?" with a 0-100 sub-score and a short
 * human-readable detail. Aggregate is weighted in `scoreRun`.
 */

export interface Check {
  pass: boolean;
  score: number;
  detail: string;
}

export interface RubricScore {
  overall: number;
  dimensions: {
    checklist_size: Check;
    risk_diversity: Check;
    evidence_refs_resolve: Check;
    business_framing: Check;
    finalization: Check;
    cost: Check;
  };
}

const WEIGHTS = {
  checklist_size: 0.10,
  risk_diversity: 0.15,
  evidence_refs_resolve: 0.30,
  business_framing: 0.15,
  finalization: 0.20,
  cost: 0.10,
};

/** 3–12 items is the sweet spot; degrades linearly outside. */
export function scoreChecklistSize(n: number): Check {
  if (n >= 3 && n <= 12) {
    return { pass: true, score: 100, detail: `${n} items (in the 3-12 sweet spot)` };
  }
  if (n === 0) return { pass: false, score: 0, detail: 'no items — hard failure' };
  if (n < 3) return { pass: false, score: 40, detail: `${n} items is too thin for most PRs` };
  if (n <= 20) return { pass: true, score: 70, detail: `${n} items — a bit verbose` };
  return { pass: false, score: 30, detail: `${n} items — noisy and hard to act on` };
}

/** Good reports span at least two risk levels; all-same is a smell. */
export function scoreRiskDiversity(risks: readonly ('high' | 'medium' | 'low')[]): Check {
  if (risks.length === 0) return { pass: false, score: 0, detail: 'no items' };
  const unique = new Set(risks);
  const counts = {
    high: risks.filter((r) => r === 'high').length,
    medium: risks.filter((r) => r === 'medium').length,
    low: risks.filter((r) => r === 'low').length,
  };
  const summary = `high=${counts.high} medium=${counts.medium} low=${counts.low}`;
  if (unique.size >= 2) return { pass: true, score: 100, detail: summary };
  if (risks.every((r) => r === 'low'))
    return { pass: true, score: 60, detail: `${summary} — all-low is fine for docs-only PRs but verify the PR really is low-impact` };
  return {
    pass: false,
    score: 40,
    detail: `${summary} — everything at one level is usually lazy prompting`,
  };
}

/**
 * Every evidence ref like `path/to/file.ts:42` must correspond to a real file
 * in the PR's changed-files list (or be an obviously-not-a-path marker). This
 * is the strongest signal against hallucinated citations — the main failure
 * mode that makes a checklist unactionable.
 */
export function scoreEvidenceRefs(
  evidence: readonly string[],
  changedFiles: readonly string[],
): Check {
  if (evidence.length === 0) {
    return { pass: false, score: 30, detail: 'no evidence cited — reviewers cannot audit the reasoning' };
  }
  const changedSet = new Set(changedFiles);
  let resolved = 0;
  const missing: string[] = [];
  for (const ref of evidence) {
    const file = ref.replace(/^`|`$/g, '').split(':')[0]!.trim();
    // ignore obvious non-file citations (e.g. "PR description", "issue #123")
    if (file.startsWith('#') || file.toLowerCase().startsWith('pr ') || !file.includes('.')) {
      resolved++;
      continue;
    }
    if (changedSet.has(file) || [...changedSet].some((c) => c.endsWith('/' + file) || c === file)) {
      resolved++;
    } else {
      missing.push(file);
    }
  }
  const ratio = resolved / evidence.length;
  const pct = Math.round(ratio * 100);
  if (ratio === 1) {
    return { pass: true, score: 100, detail: `${resolved}/${evidence.length} refs resolve` };
  }
  if (ratio >= 0.8) {
    return {
      pass: true,
      score: 80,
      detail: `${pct}% refs resolve — missing: ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ', …' : ''}`,
    };
  }
  return {
    pass: false,
    score: Math.round(ratio * 60),
    detail: `only ${pct}% of refs resolve — ${missing.length} hallucinated files: ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ', …' : ''}`,
  };
}

/**
 * Cheap lexical heuristic for business-flavoured framing. A proper judge
 * would be better, but this catches the most common drift: items whose
 * `area` or `steps` just echo file paths and function names instead of
 * user-facing behaviour.
 */
const CODEY_TOKENS = /\b(function|method|class|interface|variable|parameter|return value|export|import|typescript|unit test|mock|stub|regex|lint)\b/gi;
const USER_TOKENS = /\b(user|customer|reviewer|qa|tester|merchant|admin|flow|journey|page|endpoint|response|experience|free[- ]?tier|plan|billing|checkout|signup|login|onboarding|session|permission|role|policy|workflow|scenario)\b/gi;

export function scoreBusinessFraming(
  areas: readonly string[],
  stepsText: string,
): Check {
  const sample = (areas.join(' ') + '\n' + stepsText).toLowerCase();
  const codey = sample.match(CODEY_TOKENS)?.length ?? 0;
  const userish = sample.match(USER_TOKENS)?.length ?? 0;
  if (areas.length === 0) return { pass: false, score: 0, detail: 'no areas' };
  if (userish === 0 && codey > 2) {
    return {
      pass: false,
      score: 30,
      detail: `${codey} code-flavoured tokens, zero user-flavoured — reads like a code review, not a QA plan`,
    };
  }
  if (userish >= codey) {
    return { pass: true, score: 100, detail: `user-flavoured (userish=${userish}, codey=${codey})` };
  }
  return { pass: true, score: 70, detail: `mixed framing (userish=${userish}, codey=${codey})` };
}

export function scoreFinalization(submittedViaTool: boolean): Check {
  return submittedViaTool
    ? { pass: true, score: 100, detail: 'agent called submit_report cleanly' }
    : { pass: false, score: 50, detail: 'agent did NOT call submit_report — result came from rescue path' };
}

export function scoreCost(
  totalTokens: number | null,
  durationMs: number,
): Check {
  const tokLimit = 60_000;
  const timeLimit = 600_000; // 10 min
  const tokOk = totalTokens == null || totalTokens <= tokLimit;
  const timeOk = durationMs <= timeLimit;
  if (tokOk && timeOk) {
    return {
      pass: true,
      score: 100,
      detail: `${totalTokens ?? '?'} tokens · ${Math.round(durationMs / 1000)}s`,
    };
  }
  const reasons: string[] = [];
  if (!tokOk) reasons.push(`${totalTokens} tokens > ${tokLimit}`);
  if (!timeOk) reasons.push(`${Math.round(durationMs / 1000)}s > ${Math.round(timeLimit / 1000)}s`);
  return { pass: false, score: 40, detail: `over budget: ${reasons.join(', ')}` };
}

export function scoreRun(output: PrLensRunOutput): RubricScore {
  const { report, pr, agent, durationMs } = output;
  const stepsText = report.checklist
    .map((item) => [...item.preconditions, ...item.steps, item.expected].join(' '))
    .join('\n');

  const dimensions = {
    checklist_size: scoreChecklistSize(report.checklist.length),
    risk_diversity: scoreRiskDiversity(report.checklist.map((i) => i.risk)),
    evidence_refs_resolve: scoreEvidenceRefs(
      report.checklist.flatMap((i) => i.evidence),
      pr.changedFiles,
    ),
    business_framing: scoreBusinessFraming(
      report.checklist.map((i) => i.area),
      stepsText,
    ),
    finalization: scoreFinalization(agent.submittedViaTool),
    cost: scoreCost(agent.usage.totalTokens, durationMs),
  };

  const overall = Math.round(
    dimensions.checklist_size.score * WEIGHTS.checklist_size +
      dimensions.risk_diversity.score * WEIGHTS.risk_diversity +
      dimensions.evidence_refs_resolve.score * WEIGHTS.evidence_refs_resolve +
      dimensions.business_framing.score * WEIGHTS.business_framing +
      dimensions.finalization.score * WEIGHTS.finalization +
      dimensions.cost.score * WEIGHTS.cost,
  );

  return { overall, dimensions };
}
