import { z } from 'zod';

export const ChecklistItemSchema = z.object({
  id: z.string().describe('Short stable id, e.g. "VC-001".'),
  area: z.string().describe('Business area this item covers (e.g. "Checkout → payment retry").'),
  preconditions: z.array(z.string()).describe('Environmental or data preconditions before the test.'),
  steps: z.array(z.string()).min(1).describe('Ordered manual steps a human QA can execute.'),
  expected: z.string().describe('Concrete observable expected outcome.'),
  risk: z.enum(['high', 'medium', 'low']).describe('Business-impact risk if this path breaks.'),
  evidence: z
    .array(z.string())
    .describe('file:line or file references the agent used to justify this item.'),
});
export type ChecklistItem = z.infer<typeof ChecklistItemSchema>;

export const MemoryPatchSchema = z.object({
  rationale: z.string().describe('Why this memory update matters.'),
  additions: z
    .array(
      z.object({
        section: z.string().describe('H2 section heading for the new fact.'),
        content: z.string().describe('Markdown body — durable facts, not ephemeral PR notes.'),
      }),
    )
    .default([]),
  updates: z
    .array(
      z.object({
        section: z.string().describe('Existing section heading to replace.'),
        before: z.string().describe('Existing content verbatim.'),
        after: z.string().describe('Replacement content.'),
      }),
    )
    .default([]),
});
export type MemoryPatch = z.infer<typeof MemoryPatchSchema>;

export const VerifyReportSchema = z.object({
  summary: z
    .string()
    .describe('1–3 sentence business-flavoured summary of what this PR changes and why it matters.'),
  checklist: z.array(ChecklistItemSchema).min(1).max(20),
  memory_patch: MemoryPatchSchema.optional(),
});
export type VerifyReport = z.infer<typeof VerifyReportSchema>;
