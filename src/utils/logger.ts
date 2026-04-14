import * as core from '@actions/core';

export const log = {
  info: (msg: string) => core.info(msg),
  warn: (msg: string) => core.warning(msg),
  error: (msg: string) => core.error(msg),
  debug: (msg: string) => core.debug(msg),
  group: async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    core.startGroup(name);
    try {
      return await fn();
    } finally {
      core.endGroup();
    }
  },
};
