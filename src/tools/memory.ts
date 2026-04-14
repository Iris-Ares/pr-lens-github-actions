import { tool } from 'ai';
import { z } from 'zod';
import { readMemory } from '../memory/loader.ts';

export function readMemoryTool(repoRoot: string, memoryPath: string) {
  return tool({
    description:
      'Read the project business-memory markdown (domain facts curated across past PRs). Use at the start of every analysis to anchor your reasoning.',
    inputSchema: z.object({}),
    execute: async () => {
      const { content, exists, path } = await readMemory(repoRoot, memoryPath);
      return { path, exists, content };
    },
  });
}
