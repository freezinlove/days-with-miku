import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

// Local build receipt only. The four public assets keep their existing format.
export function cleanHead() {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  return git('status', '--porcelain') ? null : git('rev-parse', 'HEAD');
}

export function receipt(commit, sums) {
  return { commit, checksums: createHash('sha256').update(sums).digest('hex') };
}
