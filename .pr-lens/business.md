# PR-Lens business memory

_This file is the durable business memory for the PR-Lens project itself. PR-Lens will read it on every PR and propose additions when it learns something new._

## What this project does

PR-Lens is a GitHub Action that emits a **business-layer Verify Checklist** on every PR. It is not a code-review bot; it is oriented toward the human reviewer's question "what do I need to manually test?".

## Critical flows

- **Sticky comment upsert**: on every PR event, exactly one comment with the marker `<!-- pr-lens:main -->` must exist. Re-runs edit that comment, never duplicate it.
- **Fork-PR fallback**: when the token is read-only (fork PR), the run must not fail the job; it must write the checklist to the GitHub step summary instead.
- **Cost cap**: diff compression respects `max-diff-tokens`; the agent loop respects `step-budget`. Both are hard ceilings.

## Invariants

- `action.yml` inputs and `src/config.ts` schema must stay in sync (names + defaults).
- `dist/index.js` is the only runtime artefact consumers use; CI fails if it is out of date relative to `src/`.
- The business memory file (`.pr-lens/business.md`) is read-only from the agent's perspective; all writes happen via human commits after reviewing the proposed patch in the PR comment.

## Non-goals

- PR-Lens does not lint, type-check, or run tests on the diff.
- PR-Lens does not generate executable test code in v1.
- PR-Lens does not push commits or open side PRs.
