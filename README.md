# PR-Lens

> A GitHub Action that does **not** review your code. It tells your reviewer what to manually verify.

PR-Lens is a business-context-aware AI agent that runs in GitHub Actions. On every PR it:

1. Fetches the diff and PR metadata.
2. **Dynamically explores** the repo with read-only tools (list/read/grep/git) to understand which user-facing flows the change touches.
3. Reads a persisted project memory (`.pr-lens/business.md`) so business context survives across PRs.
4. Posts a single **sticky comment** containing a **Verify Checklist** — the manual QA steps a human reviewer should walk before merging — plus a copy-pasteable patch proposal for the memory doc.

It is intentionally orthogonal to code-review bots. It answers *"what should a human check?"*, not *"is this code correct?"*.

## Quick start

1. Add a workflow to your repo (`.github/workflows/pr-lens.yml`):

    ```yaml
    name: PR-Lens
    on:
      pull_request:
        types: [opened, synchronize, reopened, ready_for_review]
    permissions:
      pull-requests: write
      contents: read
    jobs:
      pr-lens:
        runs-on: ubuntu-latest
        if: github.event.pull_request.draft == false
        steps:
          - uses: actions/checkout@v4
            with: { fetch-depth: 0 }
          - uses: Iris-Ares/pr-lens-github-actions@v0
            with:
              llm-provider: openai
              llm-api-key:  ${{ secrets.LLM_API_KEY }}
              llm-model:    gpt-4.1
    ```

2. Store your provider credentials as repo secrets:
   - `LLM_API_KEY` — the API key for the provider you picked.

3. (Optional) Seed a starter memory file at `.pr-lens/business.md` with your project's domain glossary. The agent will read from it and propose additions over time.

## Inputs

| Name              | Required  | Default                          | Description |
|-------------------|-----------|----------------------------------|-------------|
| `llm-provider`    | yes       | —                                | One of `openai`, `anthropic`, `deepseek`, `google`, `groq`, `mistral`, `xai`, `openrouter`, `openai-compatible` |
| `llm-api-key`     | yes       | —                                | API key for the provider (auto-masked in logs) |
| `llm-model`       | yes       | —                                | Provider-native model id (see table below) |
| `llm-base-url`    | sometimes | —                                | Required **only** when `llm-provider: openai-compatible`. Ignored otherwise |
| `github-token`    | no        | `${{ github.token }}`            | Used to read the PR and write the comment |
| `memory-path`     | no        | `.pr-lens/business.md`           | Path to the project business-memory doc |
| `max-files`       | no        | `50`                             | Cap on changed files passed to the agent |
| `max-diff-tokens` | no        | `15000`                          | Soft cap on compressed diff tokens |
| `step-budget`     | no        | `12`                             | Hard cap on agent tool-call steps |
| `comment-marker`  | no        | `<!-- pr-lens:main -->`          | HTML marker that identifies the sticky comment |

## Supported providers

Pick a provider by name. Each uses its first-party AI SDK package, so
structured outputs, tool calling, and auth headers all work natively — no
compatibility shims.

| `llm-provider`      | Example `llm-model`                 | Env var the provider normally reads |
|---------------------|--------------------------------------|--------------------------------------|
| `openai`            | `gpt-4.1`, `gpt-4o-mini`             | `OPENAI_API_KEY` |
| `anthropic`         | `claude-sonnet-4-5-20250929`         | `ANTHROPIC_API_KEY` |
| `deepseek`          | `deepseek-chat`, `deepseek-reasoner` | `DEEPSEEK_API_KEY` |
| `google`            | `gemini-2.5-pro`                     | `GOOGLE_GENERATIVE_AI_API_KEY` |
| `groq`              | `llama-3.3-70b-versatile`            | `GROQ_API_KEY` |
| `mistral`           | `mistral-large-latest`               | `MISTRAL_API_KEY` |
| `xai`               | `grok-4`                             | `XAI_API_KEY` |
| `openrouter`        | `openai/gpt-4.1`, `anthropic/claude-sonnet-4-5` | `OPENROUTER_API_KEY` |
| `openai-compatible` | whatever the endpoint serves         | — (set `llm-base-url` + `llm-api-key`) |

The `openai-compatible` escape hatch covers self-hosted vLLM / Ollama / llama.cpp
and anything else that speaks the OpenAI `/chat/completions` protocol. Structured
outputs are enabled, so the endpoint must accept `response_format: json_schema`
(all modern vLLM builds with `--guided-json` do).

### Example: Anthropic

```yaml
- uses: Iris-Ares/pr-lens-github-actions@v0
  with:
    llm-provider: anthropic
    llm-api-key:  ${{ secrets.ANTHROPIC_API_KEY }}
    llm-model:    claude-sonnet-4-5-20250929
```

### Example: OpenRouter

```yaml
- uses: Iris-Ares/pr-lens-github-actions@v0
  with:
    llm-provider: openrouter
    llm-api-key:  ${{ secrets.OPENROUTER_API_KEY }}
    llm-model:    openai/gpt-4.1
```

### Example: self-hosted vLLM

```yaml
- uses: Iris-Ares/pr-lens-github-actions@v0
  with:
    llm-provider: openai-compatible
    llm-base-url: https://vllm.internal/v1
    llm-api-key:  ${{ secrets.LOCAL_API_KEY }}
    llm-model:    qwen2.5-7b
```

> **Breaking change from older PR-Lens releases.** Earlier versions took
> `llm-base-url` as the primary switch. You now pass `llm-provider` by name;
> `llm-base-url` is only used with `llm-provider: openai-compatible`.

## Business memory

PR-Lens treats `.pr-lens/business.md` as the project's shared durable memory of business rules, domain terms, and operational constraints. The agent:

- **Reads** the file on every run and uses it to anchor the checklist in real domain language.
- **Proposes** additions or updates in a collapsed section of the PR comment when it learns something durable from exploring the PR.

The agent never writes to the repo. Humans apply accepted memory updates by commit — this keeps the audit trail clean and the permission surface small.

A good starter `business.md` looks like:

```markdown
# Business Memory

## Domain glossary

- **Invite**: a pending membership for a non-user. Capped at 5/day on the free tier.

## Critical flows

- Checkout → payment retry loop (handled in `src/billing/retry.ts`).

## Invariants

- A user's `plan.tier` is the source of truth for all entitlement checks.
```

## Permissions & fork PRs

The workflow needs:

```yaml
permissions:
  contents: read
  pull-requests: write
```

On PRs from **forks**, the default `GITHUB_TOKEN` is read-only and posting the comment will fail. PR-Lens detects this, logs a warning, and writes the checklist to the step summary instead. If you want the comment on fork PRs, wire up `pull_request_target` — and understand that you are running trusted code against untrusted refs.

## How it differs from a normal PR review bot

| | Code-review bot | PR-Lens |
|---|---|---|
| Scope | Code correctness, style, types | Business-flow coverage to manually verify |
| Output | Line-level suggestions | Sticky QA checklist |
| Memory | Stateless per run | Persistent `business.md` curated across PRs |
| LLM | Usually managed | BYO (any OpenAI-compatible endpoint) |

## Local development

```bash
bun install
bun run typecheck
bun test
bun run build   # produces dist/index.js — commit it before tagging
```

The compiled `dist/index.js` is committed intentionally: GitHub Actions run the bundle directly without an install step.

## License

See [LICENSE](./LICENSE).
