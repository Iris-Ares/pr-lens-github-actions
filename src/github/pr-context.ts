import type { Octokit } from './client.ts';

export interface PrFile {
  filename: string;
  status: 'added' | 'modified' | 'removed' | 'renamed' | 'copied' | 'changed' | 'unchanged';
  additions: number;
  deletions: number;
  changes: number;
  /** Unified-diff patch text for this file. Absent for binaries / very large files. */
  patch?: string | undefined;
  previousFilename?: string | undefined;
}

export interface PrContext {
  owner: string;
  repo: string;
  number: number;
  title: string;
  body: string;
  baseRef: string;
  baseSha: string;
  headRef: string;
  headSha: string;
  authorLogin: string;
  isFromFork: boolean;
  htmlUrl: string;
  labels: string[];
  files: PrFile[];
}

export async function fetchPrContext(
  octokit: Octokit,
  owner: string,
  repo: string,
  number: number,
  maxFiles: number,
): Promise<PrContext> {
  const pr = await octokit.rest.pulls.get({ owner, repo, pull_number: number });

  // Paginate files; GitHub caps at 3000 files per PR and 300 per page.
  const files: PrFile[] = [];
  const iterator = octokit.paginate.iterator(octokit.rest.pulls.listFiles, {
    owner,
    repo,
    pull_number: number,
    per_page: 100,
  });
  for await (const page of iterator) {
    for (const f of page.data) {
      files.push({
        filename: f.filename,
        status: f.status as PrFile['status'],
        additions: f.additions,
        deletions: f.deletions,
        changes: f.changes,
        patch: f.patch,
        previousFilename: f.previous_filename,
      });
      if (files.length >= maxFiles) break;
    }
    if (files.length >= maxFiles) break;
  }

  return {
    owner,
    repo,
    number,
    title: pr.data.title,
    body: pr.data.body ?? '',
    baseRef: pr.data.base.ref,
    baseSha: pr.data.base.sha,
    headRef: pr.data.head.ref,
    headSha: pr.data.head.sha,
    authorLogin: pr.data.user?.login ?? 'unknown',
    isFromFork: pr.data.head.repo?.fork ?? false,
    htmlUrl: pr.data.html_url,
    labels: pr.data.labels.map((l) => (typeof l === 'string' ? l : (l.name ?? ''))),
    files,
  };
}
