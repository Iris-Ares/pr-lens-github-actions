import { ToolLoopAgent, tool, stepCountIs, hasToolCall, generateText, Output } from 'ai';
import type { LanguageModelV3 } from '@ai-sdk/provider';
import { buildToolkit } from '../tools/index.ts';
import { buildSystemPrompt, buildTaskPrompt } from './prompts.ts';
import { VerifyReportSchema, type VerifyReport } from './schemas.ts';
import { readMemory } from '../memory/loader.ts';
import type { PrContext } from '../github/pr-context.ts';
import type { CompressedDiff } from '../github/diff.ts';
import { log } from '../utils/logger.ts';

export interface RunAgentInput {
  model: LanguageModelV3;
  pr: PrContext;
  diff: CompressedDiff;
  repoRoot: string;
  memoryPath: string;
  stepBudget: number;
}

export interface AgentRunResult {
  report: VerifyReport;
  steps: number;
  /** true if the agent finished by calling submit_report; false if we fell back to rescue. */
  submittedViaTool: boolean;
  usage: {
    inputTokens: number | undefined;
    outputTokens: number | undefined;
    totalTokens: number | undefined;
  };
}

/**
 * Single-phase agent with a `submit_report` finalization tool.
 *
 * The model has the read-only exploration tools PLUS `submit_report`, whose
 * `inputSchema` is `VerifyReportSchema` itself. When the model calls
 * `submit_report`, its arguments (validated by zod at the tool boundary) ARE
 * the final report — no prose round-trip, no fence stripping, no key-name
 * drift. The loop stops cleanly on `hasToolCall('submit_report')`.
 *
 * On the final allowed step, `prepareStep` restricts the active toolset to
 * just `submit_report` and sets `toolChoice` to force it. That makes
 * `stopWhen: hasToolCall('submit_report')` fire by construction at the step
 * budget, so the rescue path below is a true safety net rather than a normal
 * fallback.
 *
 * Fallback: if finalization somehow still doesn't happen (e.g. the model
 * refuses to emit tool args despite forced-tool choice), we do one structured-
 * output rescue pass against `VerifyReportSchema` directly. All supported
 * providers know how to honor `Output.object({ schema })`, so no JSON repair
 * or alias normalisation is needed. `submittedViaTool: false` in the result is
 * a signal the model/prompt combination is struggling and worth investigating.
 */
export async function runAgent(input: RunAgentInput): Promise<AgentRunResult> {
  const memory = await readMemory(input.repoRoot, input.memoryPath);

  let submitted: VerifyReport | null = null;
  const submitReport = tool({
    description:
      'Submit the final Verify Checklist. Call this ONCE when your analysis is complete. ' +
      'The arguments you pass ARE the final report — do not also write JSON in the text response. ' +
      'After calling this, stop; do not call any more tools.',
    inputSchema: VerifyReportSchema,
    execute: async (report) => {
      submitted = report;
      return { accepted: true, items: report.checklist.length };
    },
  });

  const instructions =
    buildSystemPrompt({
      memoryContent: memory.content,
      memoryExists: memory.exists,
      memoryPath: input.memoryPath,
      pr: input.pr,
    }) +
    '\n\n## Output protocol\n' +
    '\n' +
    'When your analysis is complete you MUST finish by calling the `submit_report` tool ' +
    'with a fully-populated VerifyReport. The tool call is the ONLY way to end the run ' +
    'successfully — do not write the report in text form. On your final allowed step ' +
    '`submit_report` will be the only tool available, so budget exploration accordingly. ' +
    'After calling submit_report, stop.';

  const agent = new ToolLoopAgent({
    model: input.model,
    instructions,
    tools: {
      ...buildToolkit({
        repoRoot: input.repoRoot,
        memoryPath: input.memoryPath,
        pr: input.pr,
      }),
      submit_report: submitReport,
    },
    stopWhen: [stepCountIs(input.stepBudget), hasToolCall('submit_report')],
    prepareStep: async ({ stepNumber }) => {
      // Force finalization on the last allowed step. stepNumber is 0-indexed,
      // so with stepBudget=12 the final step is index 11.
      if (stepNumber >= input.stepBudget - 1) {
        return {
          activeTools: ['submit_report'],
          toolChoice: { type: 'tool', toolName: 'submit_report' },
        };
      }
      return undefined;
    },
    onStepFinish: async ({ stepNumber, finishReason, toolCalls }) => {
      const names = toolCalls?.map((tc) => tc.toolName).join(',') || '(text)';
      log.debug(`agent step ${stepNumber}: finish=${finishReason} tools=${names}`);
    },
  });

  const result = await agent.generate({
    prompt: buildTaskPrompt({ pr: input.pr, diff: input.diff }),
  });

  if (submitted) {
    return {
      report: submitted,
      steps: result.steps.length,
      submittedViaTool: true,
      usage: {
        inputTokens: result.usage?.inputTokens,
        outputTokens: result.usage?.outputTokens,
        totalTokens: result.usage?.totalTokens,
      },
    };
  }

  // ---- Rescue path --------------------------------------------------------
  log.warn(
    'agent exhausted step budget without calling submit_report; attempting structured-output rescue',
  );
  const rescued = await rescue(input.model, result.text ?? '');
  return {
    report: rescued.report,
    steps: result.steps.length + 1,
    submittedViaTool: false,
    usage: {
      inputTokens:
        (result.usage?.inputTokens ?? 0) + (rescued.usage?.inputTokens ?? 0) || undefined,
      outputTokens:
        (result.usage?.outputTokens ?? 0) + (rescued.usage?.outputTokens ?? 0) || undefined,
      totalTokens:
        (result.usage?.totalTokens ?? 0) + (rescued.usage?.totalTokens ?? 0) || undefined,
    },
  };
}

interface RescueResult {
  report: VerifyReport;
  usage: {
    inputTokens?: number | undefined;
    outputTokens?: number | undefined;
    totalTokens?: number | undefined;
  };
}

async function rescue(model: LanguageModelV3, text: string): Promise<RescueResult> {
  const { experimental_output: report, usage } = await generateText({
    model,
    output: Output.object({ schema: VerifyReportSchema }),
    system:
      'The draft below is a partial or malformed VerifyReport. Produce the strict JSON version. ' +
      'Use exact snake_case field names: summary, checklist, memory_patch. ' +
      'If the draft is too thin to rescue, emit a single-item checklist that flags the failure.',
    prompt: '<draft>\n' + (text || '(empty)') + '\n</draft>\n\nEmit strict JSON.',
  });

  return {
    report,
    usage: {
      inputTokens: usage?.inputTokens,
      outputTokens: usage?.outputTokens,
      totalTokens: usage?.totalTokens,
    },
  };
}

// Exposed for tests.
export const __internal = { rescue };
