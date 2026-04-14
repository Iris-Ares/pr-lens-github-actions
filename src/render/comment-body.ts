import type { VerifyReport } from '../ai/schemas.ts';
import { renderMemoryPatch } from '../memory/patch.ts';

const RISK_BADGE: Record<VerifyReport['checklist'][number]['risk'], string> = {
  high: '🔴 high',
  medium: '🟡 medium',
  low: '🟢 low',
};

export interface RenderCommentInput {
  report: VerifyReport;
  memoryPath: string;
  model: string;
  steps: number;
  tokensTotal: number | undefined;
  runUrl?: string | undefined;
  headSha: string;
}

export function renderCommentBody(input: RenderCommentInput): string {
  const { report, memoryPath, model, steps, tokensTotal, runUrl, headSha } = input;
  const lines: string[] = [];

  lines.push('### 🧭 PR-Lens — Business Verify Checklist');
  lines.push('');
  lines.push(report.summary.trim());
  lines.push('');
  lines.push('| ID | Risk | Area | Expected |');
  lines.push('|----|------|------|----------|');
  for (const item of report.checklist) {
    lines.push(
      `| \`${escapePipe(item.id)}\` | ${RISK_BADGE[item.risk]} | ${escapePipe(item.area)} | ${escapePipe(oneLine(item.expected))} |`,
    );
  }

  lines.push('');
  lines.push('<details><summary>📋 Expanded checklist — steps, preconditions, evidence</summary>');
  lines.push('');
  for (const item of report.checklist) {
    lines.push(`#### ${item.id} · ${item.area} · ${RISK_BADGE[item.risk]}`);
    if (item.preconditions.length) {
      lines.push('');
      lines.push('**Preconditions**');
      for (const p of item.preconditions) lines.push(`- ${p}`);
    }
    lines.push('');
    lines.push('**Steps**');
    item.steps.forEach((s, i) => lines.push(`${i + 1}. ${s}`));
    lines.push('');
    lines.push(`**Expected:** ${item.expected}`);
    if (item.evidence.length) {
      lines.push('');
      lines.push('**Evidence**');
      for (const e of item.evidence) lines.push(`- \`${e}\``);
    }
    lines.push('');
    lines.push('---');
    lines.push('');
  }
  lines.push('</details>');

  lines.push('');
  lines.push(`<details><summary>📚 Proposed update to <code>${memoryPath}</code> (copy to apply)</summary>`);
  lines.push('');
  lines.push(renderMemoryPatch(report.memory_patch, memoryPath));
  lines.push('');
  lines.push('</details>');

  lines.push('');
  const footerBits = [
    `head \`${headSha.slice(0, 8)}\``,
    `model \`${model}\``,
    `${steps} step${steps === 1 ? '' : 's'}`,
    tokensTotal != null ? `${tokensTotal} tokens` : null,
    runUrl ? `[run log](${runUrl})` : null,
  ].filter((v): v is string => v != null);
  lines.push(`<sub>${footerBits.join(' · ')}</sub>`);

  return lines.join('\n');
}

function escapePipe(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function oneLine(s: string): string {
  const collapsed = s.replace(/\s+/g, ' ').trim();
  return collapsed.length > 120 ? collapsed.slice(0, 117) + '…' : collapsed;
}
