import { describe, expect, test } from 'bun:test';
import { renderCommentBody } from '../src/render/comment-body.ts';
import type { VerifyReport } from '../src/ai/schemas.ts';

const sample: VerifyReport = {
  summary: 'Adds daily invite cap.',
  checklist: [
    {
      id: 'VC-001',
      area: 'Invite flow | cap',
      preconditions: ['free-tier user'],
      steps: ['open modal', 'send 6 invites'],
      expected: 'toast appears after 5th invite',
      risk: 'high',
      evidence: ['src/invites/service.ts:42'],
    },
  ],
  memory_patch: {
    rationale: 'new constraint',
    additions: [{ section: 'Billing', content: 'Free tier: 5 invites/day.' }],
    updates: [],
  },
};

describe('renderCommentBody', () => {
  test('renders header, table, expanded section, memory block, footer', () => {
    const out = renderCommentBody({
      report: sample,
      memoryPath: '.pr-lens/business.md',
      model: 'gpt-4o',
      steps: 4,
      tokensTotal: 1234,
      headSha: 'abcdef1234567890',
    });

    expect(out).toContain('🧭 PR-Lens');
    expect(out).toContain('Adds daily invite cap');
    expect(out).toContain('VC-001');
    expect(out).toContain('🔴 high');
    // Pipe characters in area must be escaped in the summary table.
    const tableLine = out.split('\n').find((l) => l.includes('VC-001'))!;
    expect(tableLine).toContain('Invite flow \\| cap');
    // Expanded block keeps the raw area heading
    expect(out).toContain('#### VC-001 · Invite flow | cap');
    expect(out).toContain('Preconditions');
    expect(out).toContain('src/invites/service.ts:42');
    expect(out).toContain('.pr-lens/business.md');
    expect(out).toContain('Free tier: 5 invites/day.');
    expect(out).toContain('model `gpt-4o`');
    expect(out).toContain('1234 tokens');
    expect(out).toContain('abcdef12');
  });

  test('handles no memory patch', () => {
    const report: VerifyReport = { ...sample, memory_patch: undefined as never };
    const out = renderCommentBody({
      report,
      memoryPath: '.pr-lens/business.md',
      model: 'x',
      steps: 1,
      tokensTotal: undefined,
      headSha: 'deadbeef',
    });
    expect(out).toContain('No memory updates proposed');
  });
});
