import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { ensureInsideRoot } from '../tools/fs-safety.ts';

export interface MemoryDoc {
  path: string;
  exists: boolean;
  content: string;
}

const MAX_MEMORY_BYTES = 128 * 1024;

export async function readMemory(repoRoot: string, relPath: string): Promise<MemoryDoc> {
  const abs = ensureInsideRoot(repoRoot, path.resolve(repoRoot, relPath));
  const s = await stat(abs).catch(() => null);
  if (!s || !s.isFile()) {
    return { path: relPath, exists: false, content: '' };
  }
  if (s.size > MAX_MEMORY_BYTES) {
    const buf = await readFile(abs);
    return {
      path: relPath,
      exists: true,
      content: buf.toString('utf8').slice(0, MAX_MEMORY_BYTES) + '\n\n[truncated]',
    };
  }
  const content = await readFile(abs, 'utf8');
  return { path: relPath, exists: true, content };
}
