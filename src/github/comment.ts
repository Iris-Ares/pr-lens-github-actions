import type { Octokit } from './client.ts';

export interface UpsertArgs {
  octokit: Octokit;
  owner: string;
  repo: string;
  issueNumber: number;
  marker: string;
  body: string;
}

export interface UpsertResult {
  action: 'created' | 'updated';
  commentId: number;
  htmlUrl: string;
}

/**
 * Find the first existing comment whose body contains the marker and update
 * it; otherwise create a new comment. The marker stays at the very top of the
 * body so matching is cheap and unambiguous.
 */
export async function upsertStickyComment(args: UpsertArgs): Promise<UpsertResult> {
  const { octokit, owner, repo, issueNumber, marker, body } = args;
  const fullBody = body.startsWith(marker) ? body : `${marker}\n${body}`;

  const existing = await findStickyComment(octokit, owner, repo, issueNumber, marker);
  if (existing) {
    const res = await octokit.rest.issues.updateComment({
      owner,
      repo,
      comment_id: existing.id,
      body: fullBody,
    });
    return { action: 'updated', commentId: res.data.id, htmlUrl: res.data.html_url };
  }

  const res = await octokit.rest.issues.createComment({
    owner,
    repo,
    issue_number: issueNumber,
    body: fullBody,
  });
  return { action: 'created', commentId: res.data.id, htmlUrl: res.data.html_url };
}

export async function findStickyComment(
  octokit: Octokit,
  owner: string,
  repo: string,
  issueNumber: number,
  marker: string,
): Promise<{ id: number; body: string } | null> {
  const iterator = octokit.paginate.iterator(octokit.rest.issues.listComments, {
    owner,
    repo,
    issue_number: issueNumber,
    per_page: 100,
  });
  for await (const page of iterator) {
    for (const c of page.data) {
      if (c.body?.includes(marker)) {
        return { id: c.id, body: c.body };
      }
    }
  }
  return null;
}
