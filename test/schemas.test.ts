import { describe, expect, test } from 'bun:test';
import { VerifyReportSchema } from '../src/ai/schemas.ts';

describe('VerifyReport schema', () => {
  test('accepts canonical report', () => {
    const r = VerifyReportSchema.parse({
      summary: 'Adds a daily-invite cap to the free tier.',
      checklist: [
        {
          id: 'VC-001',
          area: 'Invite flow — free-tier cap',
          preconditions: ['logged in as free-tier user'],
          steps: ['open invites modal', 'send 6 invites in one minute'],
          expected: 'the 6th invite shows a rate-limit toast',
          risk: 'high',
          evidence: ['src/invites/service.ts:42'],
        },
      ],
      memory_patch: {
        rationale: 'new user-facing constraint',
        additions: [{ section: 'Billing', content: 'Free tier capped at 5 invites/day.' }],
        updates: [],
      },
    });
    expect(r.checklist).toHaveLength(1);
    expect(r.checklist[0]!.risk).toBe('high');
  });

  test('rejects empty checklist', () => {
    expect(() =>
      VerifyReportSchema.parse({ summary: 's', checklist: [] }),
    ).toThrow();
  });

  test('rejects invalid risk level', () => {
    expect(() =>
      VerifyReportSchema.parse({
        summary: 's',
        checklist: [
          {
            id: 'V',
            area: 'a',
            preconditions: [],
            steps: ['x'],
            expected: 'y',
            risk: 'critical',
            evidence: [],
          },
        ],
      }),
    ).toThrow();
  });
});
