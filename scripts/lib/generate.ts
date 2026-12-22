// pi agent gateway + the generic bounded repair loop.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { run, CodedError } from './git.ts';

// pi prints the whole session transcript in --print mode; 64MB headroom.
const PI_MAX_BUFFER = 64 * 1024 * 1024;

export interface PiOpts {
  prompt: string; // system-prompt file appended to the agent
  model: string;
  thinking?: string;
  tools?: string; // e.g. 'read,bash'
}

// stripFences: drop surrounding ``` fence lines if the model added them.
export function stripFences(text: string): string {
  let out = text;
  if (out.startsWith('```')) {
    out = out.slice(3);
    const nl = out.indexOf('\n');
    if (nl >= 0) out = out.slice(nl + 1);
  }
  if (out.endsWith('\n```')) out = out.slice(0, -3);
  return out;
}

// runPi: one noninteractive pi call; the task text is the user message.
// The task travels via `@file` (a temp file) instead of argv: big ranges
// exceed ARG_MAX (E2BIG), and a large stdout overflows spawnSync's default
// 1MB maxBuffer (ENOBUFS) — both are silent status=null spawn failures.
export function runPi(task: string, opts: PiOpts): string {
  const args = ['--print', '--model', opts.model];
  if (opts.thinking) args.push('--thinking', opts.thinking);
  if (opts.tools) args.push('--tools', opts.tools);
  args.push('-ne', '--append-system-prompt', opts.prompt);
  const dir = mkdtempSync(join(tmpdir(), 'pi-task-'));
  const taskFile = join(dir, 'task.md');
  try {
    writeFileSync(taskFile, task);
    args.push(`@${taskFile}`);
    const r = run('pi', args, { maxBuffer: PI_MAX_BUFFER });
    if (r.status !== 0) throw new CodedError(`pi failed: ${(r.stderr || r.stdout).trim()}`);
    return r.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export type Attempt<T> = { ok: true; value: T } | { ok: false; errors: string; candidate: string };

// repairLoop: call attemptFn until it succeeds or maxRounds is exhausted.
// attemptFn receives the round number (1-based) and the previous candidate +
// error text (empty on round 1) so it can feed them back to the model.
export function repairLoop<T>(
  attemptFn: (ctx: { round: number; candidate: string; errors: string }) => Attempt<T>,
  maxRounds: number,
  onRetry?: (round: number, errors: string) => void,
): T {
  let candidate = '';
  let errors = '';
  for (let round = 1; round <= maxRounds; round++) {
    const res = attemptFn({ round, candidate, errors });
    if (res.ok) return res.value;
    candidate = res.candidate;
    errors = res.errors;
    if (round === maxRounds) throw new CodedError(`failed after ${maxRounds} rounds:\n${errors}`);
    onRetry?.(round, errors);
  }
  throw new CodedError('repair loop exited unexpectedly');
}
