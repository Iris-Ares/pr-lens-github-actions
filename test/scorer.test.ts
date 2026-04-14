import { describe, expect, test } from 'bun:test';
import {
  scoreChecklistSize,
  scoreRiskDiversity,
  scoreEvidenceRefs,
  scoreBusinessFraming,
  scoreFinalization,
  scoreCost,
  scoreRun,
} from '../src/evals/scorer.ts';
import type { PrLensRunOutput } from '../src/run.ts';

describe('scoreChecklistSize', () => {
  test('3-12 items is the sweet spot', () => {
    expect(scoreChecklistSize(5).score).toBe(100);
    expect(scoreChecklistSize(3).pass).toBe(true);
    expect(scoreChecklistSize(12).pass).toBe(true);
  });
  test('empty is hard fail', () => {
    expect(scoreChecklistSize(0).pass).toBe(false);
    expect(scoreChecklistSize(0).score).toBe(0);
  });
  test('too thin is mild fail', () => {
    expect(scoreChecklistSize(1).pass).toBe(false);
    expect(scoreChecklistSize(1).score).toBe(40);
  });
  test('slightly verbose is ok but penalised', () => {
    expect(scoreChecklistSize(15).pass).toBe(true);
    expect(scoreChecklistSize(15).score).toBe(70);
  });
  test('runaway is fail', () => {
    expect(scoreChecklistSize(25).pass).toBe(false);
  });
});

describe('scoreRiskDiversity', () => {
  test('at least 2 levels is full credit', () => {
    expect(scoreRiskDiversity(['high', 'medium', 'low']).score).toBe(100);
    expect(scoreRiskDiversity(['high', 'low']).pass).toBe(true);
  });
  test('all-low is tolerated for docs PRs', () => {
    const c = scoreRiskDiversity(['low', 'low', 'low']);
    expect(c.pass).toBe(true);
    expect(c.score).toBe(60);
  });
  test('all-high or all-medium is flagged', () => {
    expect(scoreRiskDiversity(['high', 'high']).pass).toBe(false);
    expect(scoreRiskDiversity(['medium', 'medium']).pass).toBe(false);
  });
});

describe('scoreEvidenceRefs', () => {
  const changed = ['source/core/Ky.ts', 'readme.md'];
  test('all refs resolve → 100', () => {
    const c = scoreEvidenceRefs(['source/core/Ky.ts:268', 'readme.md:10'], changed);
    expect(c.score).toBe(100);
  });
  test('hallucinated file drags score down and names it', () => {
    const c = scoreEvidenceRefs(['source/core/Ky.ts:1', 'src/fake.ts:99'], changed);
    expect(c.pass).toBe(false);
    expect(c.detail).toContain('src/fake.ts');
  });
  test('empty evidence is not zero but is a fail', () => {
    const c = scoreEvidenceRefs([], changed);
    expect(c.pass).toBe(false);
    expect(c.score).toBe(30);
  });
  test('non-file citations like PR description are neutral', () => {
    const c = scoreEvidenceRefs(['#42', 'PR description'], changed);
    expect(c.score).toBe(100);
  });
  test('80% resolution is a soft pass', () => {
    const refs = [
      'source/core/Ky.ts:1',
      'source/core/Ky.ts:2',
      'source/core/Ky.ts:3',
      'source/core/Ky.ts:4',
      'fake/file.ts:1',
    ];
    const c = scoreEvidenceRefs(refs, changed);
    expect(c.pass).toBe(true);
    expect(c.score).toBe(80);
  });
});

describe('scoreBusinessFraming', () => {
  test('user-flavoured language scores 100', () => {
    const c = scoreBusinessFraming(
      ['Checkout flow — payment retry'],
      'Log in as a customer and attempt checkout; the flow should retry the payment after 3 seconds',
    );
    expect(c.score).toBe(100);
  });
  test('pure code-review language is flagged', () => {
    const c = scoreBusinessFraming(
      ['Refactor utility function'],
      'The function return value of the class method uses an interface parameter; update the unit test mock',
    );
    expect(c.pass).toBe(false);
  });
  test('mixed framing gets partial credit', () => {
    const c = scoreBusinessFraming(
      ['User login — session'],
      'When the user logs in, the function returns a session token; unit test the return value',
    );
    // Heuristic-dependent: at least passing, at most 100.
    expect(c.pass).toBe(true);
  });
});

describe('scoreFinalization', () => {
  test('clean tool call → 100', () => {
    expect(scoreFinalization(true).score).toBe(100);
  });
  test('rescue path → 50', () => {
    expect(scoreFinalization(false).pass).toBe(false);
    expect(scoreFinalization(false).score).toBe(50);
  });
});

describe('scoreCost', () => {
  test('within budget is 100', () => {
    expect(scoreCost(20_000, 60_000).score).toBe(100);
  });
  test('over tokens is fail', () => {
    const c = scoreCost(100_000, 60_000);
    expect(c.pass).toBe(false);
    expect(c.detail).toContain('tokens');
  });
  test('over wall-clock is fail', () => {
    const c = scoreCost(10_000, 900_000);
    expect(c.pass).toBe(false);
    expect(c.detail).toContain('>');
  });
});

describe('scoreRun (integration)', () => {
  function sampleOutput(): PrLensRunOutput {
    return {
      report: {
        summary: 's',
        checklist: [
          {
            id: 'VC-001',
            area: 'User checkout flow',
            preconditions: ['logged in user'],
            steps: ['add item', 'proceed to checkout'],
            expected: 'order confirmation page is shown',
            risk: 'high',
            evidence: ['src/checkout.ts:10'],
          },
          {
            id: 'VC-002',
            area: 'Admin audit log',
            preconditions: [],
            steps: ['trigger a purchase', 'check admin audit'],
            expected: 'entry appears',
            risk: 'low',
            evidence: ['src/audit.ts:3'],
          },
        ],
        memory_patch: undefined,
      },
      pr: {
        owner: 'o',
        repo: 'r',
        number: 1,
        headSha: 'a'.repeat(40),
        baseSha: 'b'.repeat(40),
        isFromFork: false,
        changedFiles: ['src/checkout.ts', 'src/audit.ts'],
      },
      agent: {
        steps: 4,
        submittedViaTool: true,
        usage: { inputTokens: 1000, outputTokens: 500, totalTokens: 1500 },
      },
      diff: { includedFiles: 2, droppedFiles: 0, estimatedTokens: 800 },
      config: { model: 'm', stepBudget: 12, maxDiffTokens: 15000, maxFiles: 50 },
      durationMs: 30_000,
    };
  }

  test('a good run scores high overall', () => {
    const score = scoreRun(sampleOutput());
    expect(score.overall).toBeGreaterThanOrEqual(85);
    expect(score.dimensions.finalization.pass).toBe(true);
    expect(score.dimensions.evidence_refs_resolve.score).toBe(100);
  });

  test('rescue path + hallucinated evidence drops overall', () => {
    const out = sampleOutput();
    out.agent.submittedViaTool = false;
    out.report.checklist[0]!.evidence = ['fake/path.ts:1'];
    out.report.checklist[1]!.evidence = ['another/fake.ts:2'];
    const score = scoreRun(out);
    expect(score.dimensions.finalization.pass).toBe(false);
    expect(score.dimensions.evidence_refs_resolve.pass).toBe(false);
    expect(score.overall).toBeLessThan(60);
  });
});
