# Local testing

Four tiers. Use the cheapest one that catches the bug.

```
Tier 1 — bun test            (unit, no network, < 1s)
Tier 2 — local-run           (real LLM + any public PR, dry-run prints comment)
Tier 3 — evals               (.env + curated set of public PRs, writes a markdown report)
Tier 4 — push & self-test    (real GitHub Actions runner, posts a real comment)
```

## Tier 1 — Unit tests

Fast feedback for diff compression, sticky-comment upsert, schemas, redaction, fs-safety, comment rendering.

```bash
bun install
bun test
bun run typecheck
```

24 tests, < 100ms.

## Tier 2 — Real LLM against a public PR (no GitHub token needed)

This is the main local-development loop. **You provide your own LLM endpoint + key**, point at any public PR on github.com, and the full production code path runs on your laptop:

- config parsing
- GitHub fetch (anonymous, no auth required for public repos)
- diff compression
- agent loop with all the read-only tools
- structured-output coercion to a `VerifyReport`
- comment-body rendering

The comment is **printed to stdout**, never posted (the entry forces `PR_LENS_DRY_RUN=1`), so it's safe to target PRs you don't own.

### One-liner

```bash
LLM_BASE_URL=https://api.openai.com/v1 \
LLM_API_KEY=sk-... \
LLM_MODEL=gpt-4o \
bun scripts/local-run.ts vercel/ai#2000
```

The PR target accepts either form:

```
owner/repo#number
https://github.com/owner/repo/pull/number
```

### About GitHub auth

You **don't need a `GITHUB_TOKEN`** for public PRs — `local-run.ts` falls back to the anonymous GitHub REST API for both the initial PR fetch and the action's own Octokit calls. That's enough for a few iterations per hour.

You **do** want one if any of these apply:
- you're hitting the GitHub API rate limit (60 req/hour per IP without auth)
- the PR is in a private repo
- you want to test the actual sticky-comment write path (you'd also remove `PR_LENS_DRY_RUN=1`, but only do that on a PR you own)

```bash
GITHUB_TOKEN=ghp_... \
LLM_BASE_URL=https://api.openai.com/v1 \
LLM_API_KEY=sk-... \
LLM_MODEL=gpt-4o \
bun scripts/local-run.ts Iris-Ares/pr-lens-github-actions#42
```

### Provider matrix (BYO)

Any OpenAI-compatible `/chat/completions` endpoint works. Just swap the three `LLM_*` env vars.

| Provider              | `LLM_BASE_URL`                                       | `LLM_MODEL` example         |
|-----------------------|------------------------------------------------------|-----------------------------|
| OpenAI                | `https://api.openai.com/v1`                          | `gpt-4o`                    |
| DeepSeek              | `https://api.deepseek.com/v1`                        | `deepseek-chat`             |
| Moonshot              | `https://api.moonshot.cn/v1`                         | `kimi-k2-0905-preview`      |
| Qwen (DashScope)      | `https://dashscope.aliyuncs.com/compatible-mode/v1`  | `qwen-max`                  |
| OpenRouter            | `https://openrouter.ai/api/v1`                       | `anthropic/claude-sonnet-4` |
| Vercel AI Gateway     | `https://ai-gateway.vercel.sh/v1`                    | `anthropic/claude-sonnet-4` |
| Local Ollama          | `http://127.0.0.1:11434/v1`                          | `qwen2.5-coder:32b`         |
| Local vLLM            | `http://127.0.0.1:8000/v1`                           | the model id you started    |

### Tunables

Override the action defaults for the local run:

```bash
MEMORY_PATH=.pr-lens/business.md     # which memory doc the agent reads
MAX_FILES=80                         # cap on PR files passed to the agent
MAX_DIFF_TOKENS=20000                # diff compression budget
STEP_BUDGET=15                       # max agent tool-call steps
```

### Suggested public PRs to start with

Pick something small enough to iterate quickly, with a meaningful business surface:

| PR | Why it's a good test |
|----|----------------------|
| any small bugfix in [vercel/ai](https://github.com/vercel/ai/pulls?q=is%3Apr+is%3Aclosed) (~5–20 changed files) | Tests TypeScript exploration paths |
| any feature PR in [sindresorhus/ky](https://github.com/sindresorhus/ky/pulls?q=is%3Apr+is%3Aclosed) | Small repo, tight surface area |
| a docs-only PR | Confirms the agent recognises non-business diffs and produces a minimal checklist |

### What you should see

```
[local-run] GET https://api.github.com/repos/sindresorhus/ky/pulls/600 (unauthenticated)
[local-run] target=sindresorhus/ky#600 model=gpt-4o base=https://api.openai.com/v1 dry-run=ON
PR-Lens: sindresorhus/ky#600 (head 381ecc12)
Fetched 5 changed files
Compressed diff: 5 included, 0 dropped, ~1281 tokens
Agent produced 4 checklist items in 6 steps (tokens: in=4210 out=812)
PR_LENS_DRY_RUN=1 — skipping GitHub comment write. Dumping comment body below.

========== PR-Lens comment body ==========
<!-- pr-lens:main -->
### 🧭 PR-Lens — Business Verify Checklist

…

| ID | Risk | Area | Expected |
|----|------|------|----------|
| `VC-001` | 🔴 high | … |
…
========== end ==========
```

If you don't see the comment block, scroll up — config errors / 401s / rate-limit messages will be in the log lines above.

## Tier 3 — `.env` + eval harness

Run PR-Lens against a curated set of public PRs and get a markdown report. Good for provider/model comparison, regression tracking after prompt changes, or just seeing the kind of checklist the agent produces on different code shapes.

### Setup (once)

```bash
cp .env.example .env           # fill in LLM_BASE_URL / LLM_API_KEY / LLM_MODEL (and optional GITHUB_TOKEN)
```

`.env` is gitignored. Bun auto-loads it for `bun scripts/…` and `bun test`.

### Add / edit test cases

`evals/cases.json` holds the test set. Every case is `{ id, pr, notes? }`:

```json
{
  "cases": [
    { "id": "ky-tiny-bugfix",    "pr": "https://github.com/sindresorhus/ky/pull/600", "notes": "small baseline" },
    { "id": "ai-sdk-feature",    "pr": "https://github.com/vercel/ai/pull/2000",      "notes": "larger surface" }
  ]
}
```

`pr` accepts either a full `https://github.com/.../pull/N` URL or the short `owner/repo#N` form.

### Run all cases

```bash
bun run evals
```

Run a subset by id (supports `*` / `?` globs):

```bash
bun run evals ky-tiny-bugfix
bun run evals 'ky-*' 'ai-*'
```

Run in parallel (most providers rate-limit per key, so 1 is the safe default):

```bash
EVAL_CONCURRENCY=3 bun run evals
```

### Output

Each run creates `evals/results/<iso-timestamp>/` containing:

- `summary.md` — table of all cases with status, checklist size, step count, token usage, elapsed time, and a link to each case's detail file
- `<case-id>.md` — the full generated PR-Lens comment for that case, plus a collapsed section with the full stdout+stderr process log for debugging

`evals/results/` is gitignored so you can keep a history without polluting the repo.

Example `summary.md`:

```markdown
# PR-Lens eval run

- **When**: 2026-04-14T07:30:00Z
- **Model**: `gpt-4o`
- **Cases**: 2 total — 2 ok, 0 failed

| Case | Status | Checklist | Steps | Tokens (in/out) | Time | PR |
|------|--------|-----------|-------|-----------------|------|----|
| [`ky-tiny-bugfix`](./ky-tiny-bugfix.md) | ✅ | 4 | 6 | 4210 / 812  | 18.2s | … |
| [`ai-sdk-feature`](./ai-sdk-feature.md) | ✅ | 9 | 11 | 18340 / 2440 | 47.1s | … |
```

### Typical workflow

1. Edit a prompt in `src/ai/prompts.ts` (or a tool in `src/tools/`).
2. `bun run evals` against the existing case set.
3. Compare `evals/results/<new>/summary.md` against the previous run's summary — watch for regressions in checklist size, step count, token usage.
4. Open the per-case `.md` and skim the actual generated checklists for quality changes.

## Tier 4 — Run inside GitHub Actions on a PR you own

Final integration check before tagging `v1`. Push a branch, open a PR back to your fork or a sandbox repo, and let `.github/workflows/self-test.yml` run.

Required repo configuration:
- secret `LLM_BASE_URL`
- secret `LLM_API_KEY`
- (optional) variable `LLM_MODEL` — defaults to `gpt-4o-mini`

Verify:
- a single sticky comment appears on the PR
- pushing a new commit to the branch **edits** that comment, never creates a second one
- the bundled `dist/index.js` actually runs on `node20` in a clean Actions runner

## Common failure modes

| Symptom | Likely cause |
|---|---|
| `LLM_BASE_URL is required` | Forgot to export the LLM env vars before `bun scripts/local-run.ts`. |
| `GitHub returned 403` (rate-limited) | You're over 60 req/hour without a token; set `GITHUB_TOKEN` or wait. |
| `PR not found` on a real PR URL | Repo is private, or the URL is wrong. Private repos require `GITHUB_TOKEN` with `repo` scope. |
| `AI_APICallError: Incorrect API key` | Your `LLM_API_KEY` is wrong for the chosen `LLM_BASE_URL`. |
| Agent loop hangs / times out | The model id may not support OpenAI-style tool calling; try a `gpt-4o`-class or Claude-class model. |
| `dist/ is out of date` in CI | Run `bun run build` and commit the result. |

## Reset

`local-run.ts` writes a temp event payload under `os.tmpdir()`; nothing persists in your repo. There is no cleanup needed between runs.
