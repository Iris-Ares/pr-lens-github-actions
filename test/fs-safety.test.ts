import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { ensureInsideRoot, isLikelyBinary } from '../src/tools/fs-safety.ts';

describe('ensureInsideRoot', () => {
  const root = '/tmp/repo';

  test('allows child paths', () => {
    expect(ensureInsideRoot(root, '/tmp/repo/src/a.ts')).toBe('/tmp/repo/src/a.ts');
    expect(ensureInsideRoot(root, path.join(root, 'file.md'))).toBe('/tmp/repo/file.md');
  });

  test('allows the root itself', () => {
    expect(ensureInsideRoot(root, root)).toBe(root);
  });

  test('rejects traversal out of root', () => {
    expect(() => ensureInsideRoot(root, '/tmp/other/file')).toThrow(/escapes/);
    expect(() => ensureInsideRoot(root, path.join(root, '..', 'sibling', 'x'))).toThrow(/escapes/);
  });

  test('rejects prefix-only matches (e.g. /tmp/repo2)', () => {
    expect(() => ensureInsideRoot(root, '/tmp/repo2/file')).toThrow(/escapes/);
  });
});

describe('isLikelyBinary', () => {
  test('ascii text is not binary', () => {
    expect(isLikelyBinary(Buffer.from('const x = 1\n'))).toBe(false);
  });

  test('null byte triggers binary flag', () => {
    expect(isLikelyBinary(Buffer.from([72, 0, 101, 108, 108, 111]))).toBe(true);
  });
});
