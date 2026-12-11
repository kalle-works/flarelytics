import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import type { ChildControl } from '../src/children.js';
import { ExitGuard, type GuardedProcess } from '../src/exit-guard.js';

/** A process stand-in whose exit() runs the 'exit' listeners synchronously, as Node does. */
function fakeProcess(log: string[]) {
  const emitter = new EventEmitter();
  const proc: GuardedProcess & { exitCode?: number | string | null } = {
    on: (event: string, listener: (...args: any[]) => void) => emitter.on(event, listener),
    exit: (code: number) => {
      log.push(`exit ${code}`);
      emitter.emit('exit', code);
    },
  };
  return { proc, emit: (event: string, ...args: unknown[]) => emitter.emit(event, ...args) };
}

/** Wrangler children as the guard sees them, logging what is done to them. */
function fakeChildren(log: string[], options: { running?: number; terminate?: () => Promise<void> } = {}): ChildControl {
  return {
    count: () => options.running ?? 0,
    kill: () => log.push('children killed'),
    terminate: async () => {
      await (options.terminate ?? (() => new Promise((r) => setTimeout(r, 10))))();
      log.push('children terminated');
    },
  };
}

function guardWith(log: string[], extra: { running?: number; terminate?: () => Promise<void>; remove?: (dir: string) => void } = {}) {
  const fake = fakeProcess(log);
  const guard = new ExitGuard({
    proc: fake.proc,
    write: (text) => log.push(`write ${text}`),
    children: fakeChildren(log, extra),
    remove: extra.remove ?? ((dir) => log.push(`removed ${dir}`)),
  }).install();
  return { guard, fake };
}

describe('ExitGuard', () => {
  // Wrangler may still be reading the secrets file: it is stopped (and
  // waited for) first, then the file is deleted, then the process exits.
  it('on a signal, stops wrangler before deleting the secrets file and exits with the signal code', async () => {
    const log: string[] = [];
    const { guard } = guardWith(log);
    guard.trackSecretsDir('/tmp/s');

    await guard.onSignal('SIGHUP');

    expect(log).toEqual(['children terminated', 'exit 129', 'children killed', 'removed /tmp/s']);
  });

  it('exits at once on a second signal while waiting for wrangler', async () => {
    const log: string[] = [];
    const { guard } = guardWith(log, { terminate: () => new Promise(() => {}) });

    void guard.onSignal('SIGTERM');
    await guard.onSignal('SIGINT');

    expect(log).toEqual(['exit 130', 'children killed']);
  });

  // The key comes first so no cleanup failure can swallow it; children are
  // killed before their secrets file goes.
  it('at exit prints a held key, then kills wrangler, then deletes the secrets file', () => {
    const log: string[] = [];
    const { guard, fake } = guardWith(log);
    guard.trackSecretsDir('/tmp/s');
    guard.holdApiKey('abc123', '/p/pending-api-key');

    fake.emit('exit', 1);

    expect(log.map((line) => line.split('\n')[0] + (line.includes('QUERY_API_KEY: abc123') ? ' [key]' : ''))).toEqual([
      'write  [key]',
      'children killed',
      'removed /tmp/s',
    ]);
  });

  it('prints the key even when cleanup fails', () => {
    const log: string[] = [];
    const { guard, fake } = guardWith(log, {
      remove: () => {
        throw new Error('EBUSY');
      },
    });
    guard.trackSecretsDir('/tmp/s');
    guard.holdApiKey('abc123', '/p/pending-api-key');

    expect(() => fake.emit('exit', 1)).not.toThrow();
    expect(log.join('')).toContain('QUERY_API_KEY: abc123');
  });

  // The message must match what happened to the key: maybe stored (upload
  // started) or certainly stored (wrangler reported success), and where the
  // re-run finds it.
  it('says whether the key may be or is set on the worker, and where it is saved', () => {
    const outputFor = (deployed: boolean) => {
      const log: string[] = [];
      const { guard, fake } = guardWith(log);
      guard.holdApiKey('abc123', '/p/pending-api-key');
      if (deployed) guard.keyDeployed();
      fake.emit('exit', 1);
      return log.join('');
    };
    expect(outputFor(false)).toMatch(/may already be set/);
    expect(outputFor(true)).toMatch(/was deployed with a new API key/);
    expect(outputFor(true)).not.toMatch(/may already be set/);
    for (const deployed of [false, true]) expect(outputFor(deployed)).toContain('/p/pending-api-key');
  });

  it('does not repeat a key that was already shown', () => {
    const log: string[] = [];
    const { guard, fake } = guardWith(log);
    guard.holdApiKey('abc123', '/p/pending-api-key');
    guard.apiKeyShown();

    fake.emit('exit', 0);

    expect(log.some((line) => line.startsWith('write'))).toBe(false);
  });

  // Something else (a library) calling process.exit(0) mid-deploy must not
  // look like success to a script running the CLI.
  it('turns a code-0 exit during a deploy into a failure, and leaves a finished run alone', () => {
    const midDeploy = guardWith([], { running: 1 });
    midDeploy.fake.emit('exit', 0);
    expect(midDeploy.fake.proc.exitCode).toBe(1);

    const finished = guardWith([]);
    finished.fake.emit('exit', 0);
    expect(finished.fake.proc.exitCode).toBeUndefined();
  });
});
