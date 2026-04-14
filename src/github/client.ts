import { getOctokit, context as githubContext } from '@actions/github';
import { GitHub } from '@actions/github/lib/utils.js';

export type Octokit = ReturnType<typeof getOctokit>;

/**
 * Build an Octokit. When `token` is empty we fall back to an unauthenticated
 * client — Octokit happily reads public-repo data without auth (subject to the
 * 60 req/h rate limit). Comment-posting paths will 401 in that mode, which is
 * fine when used together with PR_LENS_DRY_RUN=1 (local testing).
 */
export function makeOctokit(token: string): Octokit {
  if (!token) {
    return new GitHub() as Octokit;
  }
  return getOctokit(token);
}

export const ghContext = githubContext;
