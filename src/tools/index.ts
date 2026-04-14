import type { Tool } from 'ai';
import { listFilesTool } from './list-files.ts';
import { readFileTool } from './read-file.ts';
import { grepTool } from './grep.ts';
import { gitDiffTool, gitLogTool } from './git.ts';
import { readMemoryTool } from './memory.ts';
import { listChangedFilesTool, getPrMetadataTool } from './pr-metadata.ts';
import type { PrContext } from '../github/pr-context.ts';

export interface ToolkitOptions {
  repoRoot: string;
  memoryPath: string;
  pr: PrContext;
}

export function buildToolkit(opts: ToolkitOptions): Record<string, Tool> {
  return {
    list_files: listFilesTool(opts.repoRoot),
    read_file: readFileTool(opts.repoRoot),
    grep: grepTool(opts.repoRoot),
    git_diff: gitDiffTool(opts.repoRoot),
    git_log: gitLogTool(opts.repoRoot),
    read_memory: readMemoryTool(opts.repoRoot, opts.memoryPath),
    list_changed_files: listChangedFilesTool(opts.pr),
    get_pr_metadata: getPrMetadataTool(opts.pr),
  };
}
