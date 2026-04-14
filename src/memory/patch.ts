import type { MemoryPatch } from '../ai/schemas.ts';

/**
 * Render a MemoryPatch as a human-apply-able markdown block. We produce a
 * pseudo-diff that's readable in a GitHub `<details>` section. It's not a
 * strict unified-diff (the agent often proposes section-level edits rather
 * than line edits) — the copy-paste target is the `after` block.
 */
export function renderMemoryPatch(patch: MemoryPatch | undefined, memoryPath: string): string {
  if (!patch || (patch.additions.length === 0 && patch.updates.length === 0)) {
    return '_No memory updates proposed for this PR._';
  }

  const parts: string[] = [];
  parts.push(`_Proposed updates to \`${memoryPath}\`. Rationale: ${patch.rationale.trim()}_`);
  parts.push('');

  if (patch.additions.length) {
    parts.push('**Additions** — append to the bottom of the file (or merge into matching section):');
    parts.push('```markdown');
    for (const a of patch.additions) {
      parts.push(`## ${a.section}`);
      parts.push('');
      parts.push(a.content.trim());
      parts.push('');
    }
    parts.push('```');
  }

  if (patch.updates.length) {
    parts.push('');
    parts.push('**Updates** — replace matching sections:');
    for (const u of patch.updates) {
      parts.push('');
      parts.push(`_Section: \`${u.section}\`_`);
      parts.push('');
      parts.push('```diff');
      for (const line of u.before.trimEnd().split('\n')) parts.push(`- ${line}`);
      for (const line of u.after.trimEnd().split('\n')) parts.push(`+ ${line}`);
      parts.push('```');
    }
  }

  return parts.join('\n');
}
