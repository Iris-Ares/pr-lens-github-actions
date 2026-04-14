import * as core from '@actions/core';
import { run } from './run.ts';

run().catch((err: unknown) => {
  const msg = err instanceof Error ? err.stack || err.message : String(err);
  // Warning, not failure: we don't want to block merges on agent errors.
  core.warning(`PR-Lens failed: ${msg}`);
});
