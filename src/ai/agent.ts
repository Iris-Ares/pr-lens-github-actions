import { ToolLoopAgent, tool, stepCountIs, hasToolCall, generateText, Output } from 'ai';
import type { LanguageModelV2 } from '@ai-sdk/provider';
import { z } from 'zod';
import { repairJson } from '@qraftr/json-repair';
import { buildToolkit } from '../tools/index.ts';
import { buildSystemPrompt, buildTaskPrompt } from './prompts.ts';
import {
  ChecklistItemSchema,
  MemoryPatchSchema,
  VerifyReportSchema,
  type VerifyReport,
} from './schemas.ts';
import { readMemory } from '../memory/loader.ts';
import type { PrContext } from '../github/pr-context.ts';
import type { CompressedDiff } from '../github/diff.ts';
import { log } from '../utils/logger.ts';

export interface RunAgentInput {
  model: LanguageModelV2;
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
 * Fallback: if the model exhausts `stepBudget` without ever calling
 * submit_report, we attempt a rescue pass:
 *   1. Try `@qraftr/json-repair` on the raw text (handles fenced / malformed
 *      but essentially-correct JSON the model wrote inline).
 *   2. If that fails, one `generateObject` call with a lenient schema and
 *      alias normalisation as a last resort.
 *
 * The rescue path exists to degrade gracefully, not as a design goal.
 * `submittedViaTool: false` in the result is a signal the model/prompt
 * combination is struggling and worth investigating.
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
    'successfully — do not write the report in text form. After calling submit_report, stop.';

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
    'agent exhausted step budget without calling submit_report; attempting rescue from raw text',
  );
  const rescued = await rescue(input.model, result.text ?? '');
  const rescueOut = rescued.usage ?? { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  return {
    report: rescued.report,
    steps: result.steps.length + (rescued.extraLlmCall ? 1 : 0),
    submittedViaTool: false,
    usage: {
      inputTokens: (result.usage?.inputTokens ?? 0) + (rescueOut.inputTokens ?? 0) || undefined,
      outputTokens: (result.usage?.outputTokens ?? 0) + (rescueOut.outputTokens ?? 0) || undefined,
      totalTokens: (result.usage?.totalTokens ?? 0) + (rescueOut.totalTokens ?? 0) || undefined,
    },
  };
}

interface RescueResult {
  report: VerifyReport;
  extraLlmCall: boolean;
  usage?: {
    inputTokens?: number | undefined;
    outputTokens?: number | undefined;
    totalTokens?: number | undefined;
  };
}

async function rescue(model: LanguageModelV2, text: string): Promise<RescueResult> {
  // Attempt 1: zero-cost library-only repair.
  if (text.trim()) {
    try {
      const raw = repairJson(text, { returnObject: true, extractJson: true });
      const normalised = normaliseAliases(raw);
      const report = VerifyReportSchema.parse(normalised);
      log.info('rescue: recovered report via @qraftr/json-repair');
      return { report, extraLlmCall: false };
    } catch (err) {
      log.debug(`rescue: library repair failed: ${(err as Error).message}`);
    }
  }

  // Attempt 2: one more LLM pass with a lenient schema, then zod-coerce.
  const Lenient = z
    .object({
      summary: z.string(),
      checklist: z.array(ChecklistItemSchema).optional(),
      items: z.array(ChecklistItemSchema).optional(),
      memory_patch: MemoryPatchSchema.optional(),
      memoryPatch: MemoryPatchSchema.optional(),
    })
    .passthrough();

  const { experimental_output: object, usage } = await generateText({
    model,
    output: Output.object({ schema: Lenient }),
    system:
      'The draft below is a partial or malformed VerifyReport. Produce the strict JSON version. ' +
      'Use exact snake_case field names: summary, checklist, memory_patch. ' +
      "If the draft is too thin to rescue, return { summary: 'Rescue failed — original output was unusable', checklist: [{id:'VC-000',area:'Unknown',preconditions:[],steps:['re-run the agent'],expected:'a valid report',risk:'low',evidence:[]}] }.",
    prompt: '<draft>\n' + (text || '(empty)') + '\n</draft>\n\nEmit strict JSON.',
  });

  const report = VerifyReportSchema.parse(normaliseAliases(object));
  return {
    report,
    extraLlmCall: true,
    usage: {
      inputTokens: usage?.inputTokens,
      outputTokens: usage?.outputTokens,
      totalTokens: usage?.totalTokens,
    },
  };
}

function normaliseAliases(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const r = raw as Record<string, unknown>;
  return {
    summary: r.summary,
    checklist: r.checklist ?? r.items ?? [],
    memory_patch: r.memory_patch ?? r.memoryPatch,
  };
}

// Exposed for tests.
export const __internal = { rescue, normaliseAliases };
