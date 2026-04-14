import { describe, expect, test } from 'bun:test';
import { renderMemoryPatch } from '../src/memory/patch.ts';

describe('renderMemoryPatch', () => {
  test('empty patch renders no-op message', () => {
    expect(renderMemoryPatch(undefined, '.pr-lens/business.md')).toContain('No memory updates');
    expect(
      renderMemoryPatch({ rationale: 'x', additions: [], updates: [] }, '.pr-lens/business.md'),
    ).toContain('No memory updates');
  });

  test('renders additions inside a markdown fenced block', () => {
    const out = renderMemoryPatch(
      {
        rationale: 'new domain fact',
        additions: [{ section: 'Billing', content: 'Free tier capped at 5 invites/day.' }],
        updates: [],
      },
      '.pr-lens/business.md',
    );
    expect(out).toContain('Additions');
    expect(out).toContain('## Billing');
    expect(out).toContain('Free tier capped');
    expect(out).toContain('```markdown');
  });

  test('renders updates as diff fences', () => {
    const out = renderMemoryPatch(
      {
        rationale: 'policy changed',
        additions: [],
        updates: [{ section: 'Auth', before: 'JWT 15m', after: 'JWT 30m' }],
      },
      '.pr-lens/business.md',
    );
    expect(out).toContain('```diff');
    expect(out).toContain('- JWT 15m');
    expect(out).toContain('+ JWT 30m');
  });
});
