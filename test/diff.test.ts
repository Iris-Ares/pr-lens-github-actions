import { describe, expect, test } from 'bun:test';
import { compressDiff } from '../src/github/diff.ts';
import type { PrFile } from '../src/github/pr-context.ts';

function file(partial: Partial<PrFile> & { filename: string; patch?: string }): PrFile {
  return {
    filename: partial.filename,
    status: partial.status ?? 'modified',
    additions: partial.additions ?? 10,
    deletions: partial.deletions ?? 5,
    changes: partial.changes ?? 15,
    patch: partial.patch,
    previousFilename: partial.previousFilename,
  };
}

describe('compressDiff', () => {
  test('includes all files when under budget', () => {
    const files = [
      file({ filename: 'src/a.ts', patch: '@@ -1 +1 @@\n-old\n+new' }),
      file({ filename: 'src/b.ts', patch: '@@ -1 +1 @@\n-x\n+y' }),
    ];
    const out = compressDiff(files, 10_000);
    expect(out.includedFiles).toEqual(expect.arrayContaining(['src/a.ts', 'src/b.ts']));
    expect(out.droppedFiles).toHaveLength(0);
    expect(out.compressedPatch).toContain('src/a.ts');
    expect(out.compressedPatch).toContain('src/b.ts');
  });

  test('drops low-priority lockfiles first when over budget', () => {
    const bigPatch = '@@ -1,20 +1,20 @@\n' + 'a\n'.repeat(200);
    const files = [
      file({ filename: 'package-lock.json', patch: bigPatch, changes: 200 }),
      file({ filename: 'src/core.ts', patch: bigPatch, changes: 200 }),
    ];
    // Budget big enough for ~one file's patch but not both.
    const out = compressDiff(files, 200);
    expect(out.includedFiles).toContain('src/core.ts');
    expect(out.droppedFiles).toContain('package-lock.json');
  });

  test('keeps header-only entry when patch is absent', () => {
    const files = [file({ filename: 'image.png', status: 'added' })];
    const out = compressDiff(files, 1_000);
    expect(out.compressedPatch).toContain('image.png');
    expect(out.compressedPatch).toContain('no inline patch');
  });

  test('prioritises source files over snapshots/fixtures', () => {
    const files = [
      file({ filename: '__snapshots__/a.snap', patch: '@@\n-a\n+b', changes: 2 }),
      file({ filename: 'src/service.ts', patch: '@@\n-a\n+b', changes: 2 }),
    ];
    const out = compressDiff(files, 10_000);
    const srcIdx = out.compressedPatch.indexOf('src/service.ts');
    const snapIdx = out.compressedPatch.indexOf('__snapshots__/a.snap');
    expect(srcIdx).toBeGreaterThanOrEqual(0);
    expect(snapIdx).toBeGreaterThanOrEqual(0);
    expect(srcIdx).toBeLessThan(snapIdx);
  });
});
