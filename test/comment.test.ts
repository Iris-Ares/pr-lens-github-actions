import { describe, expect, test } from 'bun:test';
import { upsertStickyComment, findStickyComment } from '../src/github/comment.ts';

// Minimal Octokit shape required by the module.
function fakeOctokit(initial: Array<{ id: number; body: string }>) {
  let state = [...initial];
  let nextId = (state.at(-1)?.id ?? 0) + 1;
  const calls: Array<{ op: string; args: unknown }> = [];

  const listPages = [{ data: state.map((c) => ({ ...c })) }];

  return {
    calls,
    state: () => state,
    rest: {
      issues: {
        listComments: () => ({ data: state.map((c) => ({ ...c })) }),
        createComment: async ({ body }: { body: string }) => {
          calls.push({ op: 'create', args: { body } });
          const comment = { id: nextId++, body, html_url: `https://example/c/${nextId - 1}` };
          state = [...state, { id: comment.id, body }];
          listPages[0] = { data: state.map((c) => ({ ...c })) };
          return { data: comment };
        },
        updateComment: async ({ comment_id, body }: { comment_id: number; body: string }) => {
          calls.push({ op: 'update', args: { comment_id, body } });
          state = state.map((c) => (c.id === comment_id ? { ...c, body } : c));
          listPages[0] = { data: state.map((c) => ({ ...c })) };
          return {
            data: { id: comment_id, body, html_url: `https://example/c/${comment_id}` },
          };
        },
      },
    },
    paginate: {
      iterator: () => ({
        async *[Symbol.asyncIterator]() {
          yield { data: state.map((c) => ({ ...c })) };
        },
      }),
    },
  };
}

describe('sticky comment', () => {
  test('creates when marker not found', async () => {
    const octo = fakeOctokit([{ id: 1, body: 'unrelated' }]);
    const r = await upsertStickyComment({
      octokit: octo as never,
      owner: 'o',
      repo: 'r',
      issueNumber: 5,
      marker: '<!-- pr-lens:main -->',
      body: 'hello',
    });
    expect(r.action).toBe('created');
    expect(octo.state().some((c) => c.body.startsWith('<!-- pr-lens:main -->'))).toBe(true);
  });

  test('updates existing sticky comment instead of duplicating', async () => {
    const octo = fakeOctokit([
      { id: 1, body: 'noise' },
      { id: 2, body: '<!-- pr-lens:main -->\nprev content' },
    ]);
    const r = await upsertStickyComment({
      octokit: octo as never,
      owner: 'o',
      repo: 'r',
      issueNumber: 5,
      marker: '<!-- pr-lens:main -->',
      body: 'new content',
    });
    expect(r.action).toBe('updated');
    expect(r.commentId).toBe(2);
    // Should not have created any new comment
    expect(octo.calls.some((c) => c.op === 'create')).toBe(false);
    expect(octo.state().filter((c) => c.body.includes('pr-lens:main'))).toHaveLength(1);
  });

  test('findStickyComment returns null when absent', async () => {
    const octo = fakeOctokit([{ id: 1, body: 'hi' }]);
    const found = await findStickyComment(octo as never, 'o', 'r', 1, '<!-- pr-lens:main -->');
    expect(found).toBeNull();
  });
});
